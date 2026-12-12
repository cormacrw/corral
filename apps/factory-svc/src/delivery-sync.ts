import type { ApprovalChange } from '@corral/contracts'
import { ACTIVE_OPERATION_STATES, ACTIVE_RUN_STATES, approvalFate, APPROVED_STATES, boardComplete, errorText, hasPrToLand, isOnBoard, SERVER_ACTOR, shortSha, type ApprovalFate, type DeliveryFixReport } from '@corral/core'
import { schema, type DeliveryRow, type Executor, type OperationRow, type ProjectRow } from '@corral/db'
import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { prToLand } from './delivery-sql.ts'
import { publishDelivery } from './deliveries.ts'
import { ApiFailure } from './errors.ts'
import { beginOperation, countsAsFailure, deferredConflicts, endedBy, endingText, moveOperation, recordSyncFailure, runnerUnavailable, type BranchWriterDeps, type OperationEnding } from './operations.ts'
import { refusedBrief } from './prompts.ts'
import type { RunnerHub } from './runner-hub.ts'
import { Backoff, LONGEST_POLL_MS } from './retries.ts'
import { DeliveryBranchError, deliveryResolutionBranch } from './task-base.ts'
import { endActiveRuns } from './run-lifecycle.ts'
import { checkTrivialRebase } from './github-diff.ts'

const { deliveries, projects, runs, taskIntegrationOperations: operations, tasks } = schema
type Context = { delivery: DeliveryRow, project: ProjectRow }

// Endings that say nothing against these commits: they retry at once
const RETRY_AT_ONCE: OperationEnding[] = ['targetMoved', 'interrupted', 'deliveryMerged']
// Failures on the same commits before it takes a human to retry. Each waits a
// little longer, so one bad minute doesn't use them all.
const MAX_FAILED_ATTEMPTS = 3
const RETRY_DELAY_MS = 60_000

// How often a delivery at a checkpoint of its own reads GitHub, at first and at
// most: nothing is waiting on it, and the target rarely moves between two looks
const CHECKPOINT_POLL_MS = 30_000
const CHECKPOINT_IDLE_MS = LONGEST_POLL_MS

// What a fix's candidate changes in files only the target changed, for the
// integration review. Only the runner's git can say so exactly as the push guard
// will, so a runner that can't answer holds the publish back rather than failing a run.
async function targetFileChanges(runner: RunnerHub, input: { repository: string, targetBranch: string, expectedHeadSha: string, candidateSha: string }) {
  const runnerId = runner.jobRunner()
  if (!runnerId) throw new DeliveryBranchError('No runner can read the rebase candidate yet')
  try {
    const { targetFiles } = await runner.requestOn<'delivery_rebase_inspect'>(runnerId, { kind: 'delivery_rebase_inspect', ...input })
    return targetFiles
  } catch (error) {
    throw new DeliveryBranchError(`Could not read the rebase candidate: ${errorText(error)}`)
  }
}

// The history line that says what was approved, what it became and why
function approvalChange(operation: OperationRow, delivery: DeliveryRow, commitSha: string, fate: ApprovalFate): ApprovalChange {
  return {
    event: fate.kept ? 'approval_retained' : 'approval_invalidated',
    approvedHeadSha: delivery.approvedHeadSha,
    from: operation.expectedTargetSha,
    to: commitSha,
    ontoSha: operation.ontoSha,
    operationId: operation.id,
    resolutionTaskId: null,
    ...(operation.fixReport && { fixRunId: operation.fixReport.runId }),
    resolutionReview: null,
    reason: fate.reason,
    summary: `Approved ${shortSha(delivery.approvedHeadSha)}, rebased ${shortSha(operation.expectedTargetSha)} to ${shortSha(commitSha)}. ${fate.reason}`
  }
}

// Keeps a delivery branch on top of its target branch (D27). Every rebase is a
// journaled operation in the same table as task integration, whose one-active-
// per-delivery index is the delivery's writer lock, so the two can never both publish.
// The rest of this runs inside TaskIntegrator's serialized pass, and each step
// can be worked out again from the journal and the remote after a restart.
//
// A clean rebase is mechanical and keeps approval. A conflict before the final
// checkpoint is only noted: the lock goes and the delivery carries on, because the
// target may move again and each resolution costs a run (COR-445). At the final
// checkpoint it stays on an isolated candidate branch: the operation holds the lock while a developer
// run on the delivery, with no task, works on it (D29). CI and integration review
// fixes take the same path. Only a reported candidate is pushed to the delivery
// branch, and approval crosses it only when approvalFate says so; a question
// goes to the human on the same operation.
export class DeliverySynchronizer {
  #d: BranchWriterDeps
  #poll: Backoff

  constructor(deps: BranchWriterDeps) {
    this.#d = deps
    this.#poll = new Backoff(CHECKPOINT_POLL_MS, CHECKPOINT_IDLE_MS, () => this.#now())
  }

  #now(): Date {
    return this.#d.now()
  }

  // Deliveries at a checkpoint of their own: every task is in, so they're heading
  // for review or merge. Those with tasks to come sync when one integrates,
  // and those it looked at lately wait their turn.
  async due(): Promise<string[]> {
    const { db } = this.#d
    const rows = await db.select({ id: deliveries.id }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId))
      .where(and(prToLand(deliveries), isNull(deliveries.syncError), eq(projects.paused, false)))
    const dueIds = rows.map(r => r.id).filter(id => this.#poll.due(id))
    if (dueIds.length === 0) return []
    const boardTasks = await db.select({ parentId: tasks.parentId, status: tasks.status, type: tasks.type })
      .from(tasks).where(and(inArray(tasks.parentId, dueIds), isNull(tasks.deletedAt)))
    const byDelivery = Map.groupBy(boardTasks.filter(t => isOnBoard(t.status)), t => t.parentId!)
    return dueIds.filter(id => boardComplete(byDelivery.get(id) ?? []))
  }

  // The checkpoint: writes the intent when the target has moved. Deduplicated
  // by the delivery row lock and the writer lock, so polls can't start a second one.
  async begin(parentId: string): Promise<OperationRow | null> {
    const { db, github, runner } = this.#d
    if (this.#d.gate.halted || !runner.jobRunner()) return null
    const [row] = await db.select({ delivery: deliveries, project: projects }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId)).where(eq(deliveries.id, parentId))
    if (!row || !this.#eligible(row.delivery, row.project)) return null
    const { delivery, project } = row
    // An integration review is judging this head; it finishes first
    const [reviewing] = await db.select({ id: runs.id }).from(runs).where(and(eq(runs.parentId, parentId), inArray(runs.state, [...ACTIVE_RUN_STATES]))).limit(1)
    if (reviewing) return null
    // Before the reads, so a failed one waits too. A rebase starts the count again.
    this.#poll.later(parentId)
    const head = await github.branchHead(project.repository, delivery.branch!)
    const onto = await github.branchHead(project.repository, project.defaultBranch)
    if (!head || !onto) return null
    if (await github.behindBy(project.repository, project.defaultBranch, head) === 0) {
      await this.#clearDeferred(parentId)
      return null
    }
    if (await this.#prShut(delivery, project)) return null
    // The same commits would conflict the same way. Approval is what changes that.
    const deferred = (await deferredConflicts(db, [parentId])).get(parentId)
    if (deferred?.expectedTargetSha === head && deferred.ontoSha === onto && !finalCheckpoint(delivery, head)) return null
    const failures = await this.#failures(db, delivery, head, onto)
    const last = failures[0]
    if (last && this.#now().getTime() - last.updatedAt.getTime() < RETRY_DELAY_MS * failures.length) return null
    const created = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
      if (!locked || !this.#eligible(locked, project)) return null
      const [liveRun] = await tx.select({ id: runs.id }).from(runs).where(and(eq(runs.parentId, parentId), inArray(runs.state, [...ACTIVE_RUN_STATES]))).limit(1)
      if (liveRun) return null
      const created = await beginOperation(tx, { parentId, kind: 'rebase', expectedTargetSha: head, ontoSha: onto })
      if (created) await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId, event: 'rebase_requested', headSha: head }))
      return created
    })
    if (created) this.#poll.clear(parentId)
    return created
  }

  #eligible(delivery: DeliveryRow, project: ProjectRow): boolean {
    return !project.paused && !delivery.syncError && hasPrToLand(delivery)
  }

  // A PR closed without merging can be reopened, unless its branch was
  // force-pushed: GitHub refuses that. Its delivery may also be work the human
  // dropped, so nothing is rebased until the PR is open again. A PR that merged
  // is on its way to the merge pass, which records it.
  async #prShut(delivery: DeliveryRow, project: ProjectRow): Promise<boolean> {
    if (!delivery.prNumber) return false
    const pr = await this.#d.github.getPullRequest(project.repository, delivery.prNumber)
    return pr.state !== 'open' || pr.merged
  }

  // Newest first. A retry starts the count again, and a moved commit is new work.
  #failures(db: Executor, delivery: DeliveryRow, head: string, onto: string) {
    return db.select().from(operations).where(and(
      eq(operations.parentId, delivery.id), eq(operations.kind, 'rebase'), eq(operations.state, 'failed'), eq(operations.expectedTargetSha, head), eq(operations.ontoSha, onto),
      countsAsFailure([...RETRY_AT_ONCE, 'conflictDeferred', 'conflictGone']), delivery.syncRetriedAt ? gte(operations.createdAt, delivery.syncRetriedAt) : undefined
    )).orderBy(desc(operations.createdAt))
  }

  // One step. True when the delivery should be looked at again now.
  async step(operation: OperationRow): Promise<boolean> {
    const { db } = this.#d
    const [row] = await db.select({ delivery: deliveries, project: projects }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId)).where(eq(deliveries.id, operation.parentId))
    if (row!.delivery.reviewState === 'merged') return this.#fail(operation, row!, endingText('deliveryMerged'))
    if (operation.state === 'pending') return this.#prepare(operation, row!)
    if (operation.state === 'reconciling') return this.#reconcile(operation, row!)
    if (operation.fix) return this.#awaitFix(operation, row!)
    // Running with a clean candidate, unless it was cut off before it had one
    const candidate = operation.resultHeadSha
    if (candidate && this.#d.runner.isOnline(operation.runnerId)) return this.#publish(operation, row!, candidate, operation.runnerId!)
    return this.#fail(operation, row!, endingText('interrupted'))
  }

  async #prepare(pending: OperationRow, ctx: Context): Promise<boolean> {
    const { db, runner } = this.#d
    if (this.#d.gate.halted || ctx.project.paused) return false
    const runnerId = runner.jobRunner()
    if (!runnerId) return false
    const operation = await moveOperation(db, pending, ['pending'], { state: 'running', runnerId, updatedAt: this.#now() })
    if (!operation) return false
    let prepared
    try {
      prepared = await runner.requestOn<'delivery_rebase_prepare'>(runnerId, {
        kind: 'delivery_rebase_prepare', repository: ctx.project.repository, deliveryBranch: ctx.delivery.branch!, expectedHeadSha: operation.expectedTargetSha, ontoSha: operation.ontoSha!
      })
    } catch (error) {
      return this.#fail(operation, ctx, runnerError(error))
    }
    switch (prepared.status) {
      case 'up_to_date':
        await this.#complete(operation, ctx, operation.expectedTargetSha)
        return true
      case 'moved':
        return this.#fail(operation, ctx, endingText('targetMoved'))
      case 'failed':
        return this.#fail(operation, ctx, `The rebase failed: ${prepared.error ?? 'unknown error'}`)
      case 'conflict':
        // Preparing can take minutes. Nothing was written, so it starts over.
        if (this.#d.gate.halted || await this.#paused(ctx.project)) {
          await moveOperation(db, operation, ['running'], { state: 'pending', updatedAt: this.#now() })
          return false
        }
        // Approval waits for the writer lock, so this read can't go stale
        if (!finalCheckpoint(await this.#current(ctx.delivery), operation.expectedTargetSha)) return this.#defer(operation, ctx, prepared.files)
        await this.#startFix(operation, ctx, prepared.files)
        return false
      case 'rebased': {
        const [ready] = await db.update(operations).set({ resultHeadSha: prepared.commitSha, updatedAt: this.#now() }).where(eq(operations.id, operation.id)).returning()
        return this.#publish(ready!, ctx, prepared.commitSha!, runnerId)
      }
    }
  }

  async #current(delivery: DeliveryRow): Promise<DeliveryRow> {
    const [row] = await this.#d.db.select().from(deliveries).where(eq(deliveries.id, delivery.id))
    return row!
  }

  // Nothing was written and nothing failed. Ending the operation frees the
  // writer lock, so tasks and reviews carry on; the next checkpoint tries again
  // if the commits have moved, and resolves it for real once approved.
  async #defer(operation: OperationRow, { delivery, project }: Context, files: string[]): Promise<boolean> {
    const { db } = this.#d
    await db.transaction(async (tx) => {
      const ended = await moveOperation(tx, operation, ACTIVE_OPERATION_STATES, { state: 'failed', error: endingText('conflictDeferred'), conflictFiles: files, updatedAt: this.#now() })
      if (ended) await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'conflict_deferred', summary: `The rebase onto ${project.defaultBranch} conflicts${files.length ? ` in ${files.join(', ')}` : ''}.`, files }))
    })
    await this.#publishDelivery(delivery.id)
    return true
  }

  // A hand rebase or GitHub's update branch writes no operation of ours
  async #clearDeferred(parentId: string): Promise<void> {
    const deferred = (await deferredConflicts(this.#d.db, [parentId])).get(parentId)
    if (!deferred) return
    await this.#d.db.update(operations).set({ error: endingText('conflictGone'), updatedAt: this.#now() }).where(eq(operations.id, deferred.id))
    await this.#publishDelivery(parentId)
  }

  // The developer starts from the delivery head on a branch of its own, and the
  // operation keeps the writer lock so that head stays good for the final push.
  // The delivery's approval stands until the publish step has judged the result.
  async #startFix(operation: OperationRow, { delivery, project }: Context, files: string[]): Promise<void> {
    const { db } = this.#d
    const brief = `The rebase onto ${project.defaultBranch} conflicts${files.length ? ` in ${files.join(', ')}` : ''}.`
    await db.transaction(async (tx) => {
      await tx.update(operations).set({ fix: 'conflict', fixBrief: brief, conflictFiles: files, updatedAt: this.#now() }).where(eq(operations.id, operation.id))
      await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'fix_started', fix: 'conflict', operationId: operation.id, summary: brief, files }))
    })
    await this.#publishDelivery(delivery.id)
    this.#d.wake([])
  }

  // A reported candidate moves on; until then the claim keeps a developer on it
  async #awaitFix(operation: OperationRow, ctx: Context): Promise<boolean> {
    const report = operation.fixReport
    if (!report || ctx.delivery.syncError) return false
    const runnerId = this.#d.runner.jobRunner()
    if (!runnerId || await this.#held(ctx)) return false
    await this.#checkFix(operation, ctx, report)
    const reReviewed = report.behaviourChanged || operation.fix === 'review'
    if (reReviewed && !await this.#keepTargetFiles(operation, ctx, report)) return false
    return this.#push(operation, ctx, report.headSha, runnerId, reReviewed)
  }

  // Before the push, which is the last the guard sees of these. The integration
  // review is their whole review (COR-434). No answer waits for the next pass.
  async #keepTargetFiles(operation: OperationRow, { project }: Context, report: DeliveryFixReport): Promise<boolean> {
    try {
      const targetFiles = await targetFileChanges(this.#d.runner, { repository: project.repository, targetBranch: project.defaultBranch, expectedHeadSha: operation.expectedTargetSha, candidateSha: report.headSha })
      await this.#d.db.update(operations).set({ fixReport: { ...report, targetFiles } }).where(eq(operations.id, operation.id))
      return true
    } catch (error) {
      if (error instanceof DeliveryBranchError) return false
      throw error
    }
  }

  // Before the push: afterwards the old head is unreachable. Only a conflict
  // reported as unchanged on an approved head has anything riding on this.
  // Fails closed if GitHub comparison fails so approval is never preserved blindly.
  async #checkFix(operation: OperationRow, { delivery, project }: Context, report: DeliveryFixReport): Promise<void> {
    if (operation.fix !== 'conflict' || report.behaviourChanged || !APPROVED_STATES.includes(delivery.reviewState)) return
    const compared = await this.#compareApproved(operation, project, report.headSha)
    await this.#d.db.update(operations).set({ fixReport: { ...report, ...compared } }).where(eq(operations.id, operation.id))
  }

  // What the candidate changes outside the conflicted files, against the
  // approved head, on the server's own account
  async #compareApproved(operation: OperationRow, project: ProjectRow, candidate: string): Promise<{ outsideConflicts: string[], checkError: string | null }> {
    const check = await checkTrivialRebase(this.#d.github, project.repository, { baseBranch: project.defaultBranch, approvedHeadSha: operation.expectedTargetSha, newHeadSha: candidate, conflictedFiles: operation.conflictFiles ?? [] })
    return { outsideConflicts: check.failures.find(f => f.condition === 'changes_outside_conflicts')?.files ?? [], checkError: check.error ?? null }
  }

  // A rebase can outlast the PR it's for. It keeps its candidate to publish if
  // the PR is reopened.
  async #held({ delivery, project }: Context): Promise<boolean> {
    if (!this.#poll.due(delivery.id)) return true
    const shut = await this.#prShut(delivery, project)
    if (shut) this.#poll.later(delivery.id)
    return shut
  }

  async #publish(operation: OperationRow, ctx: Context, candidate: string, runnerId: string): Promise<boolean> {
    return !await this.#held(ctx) && this.#push(operation, ctx, candidate, runnerId)
  }

  // `reviewed` is the server's word that a reviewer sees this commit's changes to
  // target-only files: a review fix, or a fix reported as changing behaviour,
  // goes back to integration review. Only then may the runner let them through.
  async #push(operation: OperationRow, ctx: Context, candidate: string, runnerId: string, reviewed = false): Promise<boolean> {
    const { db, runner } = this.#d
    const { project, delivery } = ctx
    // Read now: a candidate can take minutes to prepare. A stopped operation
    // stays running, to resume as it was.
    if (this.#d.gate.halted || await this.#paused(project)) return false
    // From here the result is unknown until the branch has been read
    const pushing = await moveOperation(db, operation, ['running'], { state: 'reconciling', resultHeadSha: candidate, error: null, pushAttempts: operation.pushAttempts + 1, updatedAt: this.#now() })
    if (!pushing) return false
    // Nothing was sent, so this isn't an unknown result
    if (this.#d.gate.halted) {
      await db.update(operations).set({ state: 'running', pushAttempts: operation.pushAttempts }).where(eq(operations.id, operation.id))
      return false
    }
    let error: string | null
    try {
      const result = await runner.requestOn<'delivery_rebase_push'>(runnerId, {
        kind: 'delivery_rebase_push', repository: project.repository, deliveryBranch: delivery.branch!, targetBranch: project.defaultBranch, expectedHeadSha: operation.expectedTargetSha, ontoSha: operation.ontoSha!, candidateSha: candidate, reviewed
      })
      if (result.rejected) {
        await this.#reject(pushing, ctx, result.rejected)
        return false
      }
      error = result.error
    } catch (failure) {
      error = runnerError(failure)
    }
    if (error) await db.update(operations).set({ error }).where(eq(operations.id, operation.id))
    return true
  }

  async #paused(project: ProjectRow): Promise<boolean> {
    const [row] = await this.#d.db.select({ paused: projects.paused }).from(projects).where(eq(projects.id, project.id))
    return row?.paused ?? true
  }

  // The push checks found the candidate wrong, and nothing left the runner. A
  // fix goes back to its developer, still holding the lock.
  async #reject(operation: OperationRow, ctx: Context, reason: string): Promise<void> {
    if (operation.fix) return this.#refuseFix(operation, ctx, reason)
    await this.#d.db.update(operations).set({ state: 'running', resultHeadSha: null, pushAttempts: 0, updatedAt: this.#now() }).where(eq(operations.id, operation.id))
    await this.#fail({ ...operation, state: 'running' }, ctx, `Corral's own rebase was rejected: ${reason}`)
  }

  // Back to a developer with the reason, on the same candidate, within a bound
  async #refuseFix(operation: OperationRow, { delivery, project }: Context, reason: string): Promise<void> {
    const { db } = this.#d
    const attempts = operation.fixAttempts + 1
    await db.transaction(async (tx) => {
      await tx.update(operations).set({ state: 'running', resultHeadSha: null, pushAttempts: 0, fixReport: null, fixAttempts: attempts, fixBrief: refusedBrief(operation.fixBrief ?? '', reason), updatedAt: this.#now() }).where(eq(operations.id, operation.id))
      await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'fix_refused', fix: operation.fix!, operationId: operation.id, summary: reason }))
      if (attempts >= MAX_FAILED_ATTEMPTS) await recordSyncFailure(tx, project, delivery.id, `Corral refused the candidate ${attempts} times: ${reason}`, this.#now())
    })
    await this.#publishDelivery(delivery.id)
    this.#d.wake([])
  }

  // The delivery branch says what happened. A failed read leaves it for a later pass.
  async #reconcile(operation: OperationRow, ctx: Context): Promise<boolean> {
    const { db, github } = this.#d
    const { project, delivery } = ctx
    let head
    try {
      head = await github.branchHead(project.repository, delivery.branch!)
    } catch (error) {
      console.error(`Could not read the delivery branch for rebase ${operation.id}`, error)
      return false
    }
    if (head === operation.resultHeadSha) {
      await this.#complete(operation, ctx, operation.resultHeadSha!)
      return true
    }
    if (head !== operation.expectedTargetSha) return this.#fail(operation, ctx, endingText('targetMoved'))
    const error = operation.error ?? 'The push did not reach the task\'s branch'
    if (!operation.fix) return this.#fail(operation, ctx, error)
    // A reported fix is worth keeping: push it again after a backoff, within a bound
    await db.update(operations).set({ state: 'running', updatedAt: this.#now() }).where(eq(operations.id, operation.id))
    if (operation.pushAttempts < MAX_FAILED_ATTEMPTS) {
      this.#poll.later(delivery.id)
      return false
    }
    await recordSyncFailure(db, project, delivery.id, error, this.#now())
    await this.#publishDelivery(delivery.id)
    return false
  }

  // Nothing else could publish a fix's candidate. The next checkpoint, or the
  // next look at CI, starts again from the branch as it is.
  async #retireFix(operation: OperationRow, { delivery, project }: Context, reason: string): Promise<void> {
    const { db, github } = this.#d
    await db.transaction(tx => endActiveRuns(tx, eq(runs.operationId, operation.id), { state: 'interrupted', error: reason }, this.#now()))
    await github.deleteBranch(project.repository, deliveryResolutionBranch(operation.id)).catch(error => console.error(`Could not delete the fix candidate of ${delivery.id}`, error))
  }

  async #complete(operation: OperationRow, { delivery, project }: Context, commitSha: string): Promise<void> {
    const { db, github } = this.#d
    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(deliveries).where(eq(deliveries.id, delivery.id)).for('update')
      const done = await moveOperation(tx, operation, ACTIVE_OPERATION_STATES, { state: 'succeeded', resultHeadSha: commitSha, error: null, updatedAt: this.#now() })
      if (!done) return
      // Checks and the merge gate read the new head, so keeping approval never
      // skips them. Losing it sends the delivery back through the reconcile pass.
      const fate = approvalFate(done, locked!, commitSha)
      // A CI or review fix doesn't move the delivery on the target
      const onto = done.fix && done.fix !== 'conflict' ? locked!.approvedBaseSha : operation.ontoSha
      const reviewFix = done.fix === 'review'
      const approval = fate?.kept
        ? { prHeadSha: commitSha, approvedBaseSha: onto }
        : fate || reviewFix ? { reviewState: 'open' as const, approvedHeadSha: null, approvedBaseSha: null } : {}
      await tx.update(deliveries).set({ syncError: null, ...approval, updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
      await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', done.fix && done.fix !== 'conflict'
        ? { parentId: delivery.id, event: 'fix_published', fix: done.fix, operationId: done.id, from: operation.expectedTargetSha, to: commitSha }
        : { parentId: delivery.id, event: 'rebased', from: operation.expectedTargetSha, to: commitSha }))
      if (done.fixReport && commitSha !== operation.expectedTargetSha) await tx.update(runs).set({ reReviewed: reviewFix || (fate ? !fate.kept : null) }).where(eq(runs.id, done.fixReport.runId))
      if (fate) await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, ...approvalChange(done, locked!, commitSha, fate) }))
    })
    await this.#publishDelivery(delivery.id)
    if (operation.fix) await github.deleteBranch(project.repository, deliveryResolutionBranch(operation.id)).catch(error => console.error(`Could not delete the rebase candidate of ${delivery.id}`, error))
  }

  // True: look at the delivery again now. Other endings wait for a later pass, and
  // enough of them on the same commits stop until a human retries.
  async #fail(operation: OperationRow, { delivery, project }: Context, error: string): Promise<boolean> {
    const { db } = this.#d
    await moveOperation(db, operation, ACTIVE_OPERATION_STATES, { state: 'failed', error, updatedAt: this.#now() })
    await appendAudit(db, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'rebase_failed', summary: error }))
    if (operation.fix) await this.#retireFix(operation, { delivery, project }, error)
    const retry = endedBy(error, ...RETRY_AT_ONCE)
    const failures = retry ? [] : await this.#failures(db, delivery, operation.expectedTargetSha, operation.ontoSha!)
    if (failures.length >= MAX_FAILED_ATTEMPTS) await recordSyncFailure(db, project, delivery.id, `Rebasing onto ${project.defaultBranch} failed ${failures.length} times: ${error}`, this.#now())
    await this.#publishDelivery(delivery.id)
    return retry
  }

  async #publishDelivery(parentId: string): Promise<void> {
    await publishDelivery(this.#d.db, this.#d.events, parentId)
  }
}

// Cleared to merge, on the head that was cleared: the last rebase this delivery
// needs, so a conflict is worth a developer's run now. Any other head is about
// to lose approval.
const finalCheckpoint = (delivery: DeliveryRow, head: string) => delivery.reviewState === 'ready_to_merge' && delivery.prHeadSha === head

// Only genuine disconnects/offline errors avoid spending a retry attempt; job
// execution failures count toward MAX_FAILED_ATTEMPTS.
function runnerError(error: unknown): string {
  const text = errorText(error)
  if ((error instanceof ApiFailure && error.body.code === 'runner_offline') || text === 'Runner disconnected') {
    return runnerUnavailable(text)
  }
  return text
}
