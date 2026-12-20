import type { ShownHumanCheck } from '@corral/contracts'
import { errorText, failedMergeGates, SERVER_ACTOR, shortSha, TRANSITION_RULES, type Actor, type GateCheck, type MergeGateFacts, type TaskStatus } from '@corral/core'
import { schema, type Database, type Executor, type ProjectRow, type TaskRow } from '@corral/db'
import { and, asc, eq, exists, isNull, sql } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { requiredChecks } from './checks.ts'
import { CiReruns } from './ci-reruns.ts'
import { publishDependents } from './dependent-tasks.ts'
import { ApiFailure } from './errors.ts'
import type { EventBus } from './events.ts'
import { heldHumanChecks, unseenHumanChecks } from './human-checks.ts'
import { isTransient, SharedReads, type CheckResult, type GateReads, type GitHubClient, type PullRequest } from './github.ts'
import { activeRebase } from './operations.ts'
import { carryApproval, latestApproval } from './rebase-review.ts'
import { Backoff, HeadAttempts, LONGEST_POLL_MS, MAX_MERGE_ATTEMPTS, RETRY_MAX_MS } from './retries.ts'
import { triageCap } from './retry-recovery.ts'
import type { RunnerHub } from './runner-hub.ts'
import { evidenceState, taskBase } from './task-base.ts'
import { lockLiveTask, lockTask } from './task-rows.ts'
import { ciFailed, settleTask, type ServerChange } from './task-settle.ts'
import { verdictForSubmission } from './task-submissions.ts'
import { loadTasks } from './task-views.ts'
import { applyTransition, recordTaskMerged } from './tasks.ts'
import { addCommentWithTransition } from './comments.ts'

const { reviews, tasks } = schema

const MERGED_OUTSIDE_FROM: readonly TaskStatus[] = TRANSITION_RULES.merged_outside.from

// How long a requested base update may take to show on the PR. Past this the
// request is taken as lost and made again.
const REBASE_WAIT_MS = 5 * 60_000
// How often a task waiting on CI is looked at, at first and at most: each
// look is three GitHub calls, and merges landing a minute later cost nothing
const CI_POLL_MS = 30_000
const CI_POLL_MAX_MS = LONGEST_POLL_MS
// After GitHub or the runner failed to answer
const RETRY_MS = 30_000

// Developers always rebase; a merge of the base would put merge commits on
// the branch (and Corral pushes with --force-with-lease, so rebases push)
function rebaseInstruction(defaultBranch: string): string {
  return `Rebase onto \`origin/${defaultBranch}\`, resolve the conflicts, and report pr_rebased.`
}

interface MergeDeps {
  db: Database
  events: EventBus
  github: GitHubClient
  runner: RunnerHub
  // The kill switch or the update hold: nothing merges
  gate: { readonly halted: boolean }
  now: () => Date
  wake: (taskIds: string[]) => void
}

// Whether a task may be merged right now, from live GitHub data
interface GateReport {
  pr: PullRequest
  facts: MergeGateFacts
  checks: CheckResult[]
  requiredPassing: GateCheck[]
  // The approval for the current commit, if any
  approvalRunId: string | null
}

// flows.md steps 7b–10: a task in Ready to merge (approved by the reviewer,
// and by the human when flagged) waits for CI and the base branch, the gates
// run against live GitHub data, then Corral merges. Never an agent, and
// never Merged without GitHub confirming it.
export class MergeOrchestrator {
  #d: MergeDeps
  #attempts = new HeadAttempts()
  #ciPoll: Backoff
  #reruns: CiReruns
  #retry: Backoff
  // The commit each task's failed gates were last recorded for
  #gatesNoted = new Map<string, string>()
  #display: SharedReads | null = null
  // Tasks being advanced right now: a tick and a human approval can overlap
  #busy = new Set<string>()

  constructor(deps: MergeDeps) {
    this.#d = deps
    this.#ciPoll = new Backoff(CI_POLL_MS, CI_POLL_MAX_MS, () => this.#now())
    this.#reruns = new CiReruns(deps.github, () => this.#now())
    this.#retry = new Backoff(RETRY_MS, RETRY_MAX_MS, () => this.#now())
  }

  // For showing gates, where page refetches overlap. A merge makes its own reads.
  get displayReads(): GateReads {
    this.#display ??= new SharedReads(this.#d.github)
    return this.#display
  }

  #now(): Date {
    return this.#d.now()
  }

  // Merges being advanced right now; a redeploy waits for these
  get inFlight(): number {
    return this.#busy.size
  }

  // A task's status changed outside this pass, by the integration or rebase
  // pass: published, and its worktrees cleaned up once Merged
  async settled(taskId: string): Promise<void> {
    if ((await this.#publish(taskId))?.status === 'merged') await this.cleanup(taskId)
  }

  async tick(): Promise<void> {
    if (this.#d.gate.halted || !this.#d.runner.online) return
    await this.#promoteApproved()
    const waiting = await this.#d.db.select({ task: tasks, project: schema.projects }).from(tasks)
      .innerJoin(schema.projects, eq(schema.projects.id, tasks.projectId))
      .where(and(eq(tasks.status, 'ready_to_merge'), isNull(tasks.leaseRunId), isNull(tasks.deletedAt), eq(tasks.paused, false), eq(schema.projects.paused, false)))
      .orderBy(asc(tasks.updatedAt))
    for (const { task, project } of waiting) {
      if (this.#d.gate.halted) return
      if (task.type === 'design') continue
      if (task.prNumber && task.headSha && this.#retry.due(task.id) && this.#ciPoll.due(task.id)) await this.#advanceOnce(task, project)
    }
  }

  // Approvals recorded before Ready to merge existed left the task in Agent
  // review; move them on as the reviewer's approval does now. A reviewer claim
  // skips exactly the tasks with a verdict for this submission, so an approval
  // from before a later submission gets a fresh review (flows.md step 6) and
  // only one that claim would leave waiting forever is moved on.
  async #promoteApproved(): Promise<void> {
    const { db } = this.#d
    const approved = await db.select({ id: tasks.id, headSha: tasks.headSha, rebaseOnly: tasks.rebaseOnly }).from(tasks)
      .innerJoin(schema.projects, eq(schema.projects.id, tasks.projectId))
      .where(and(
        eq(tasks.status, 'agent_review'),
        eq(tasks.integrationProtocol, 0),
        isNull(tasks.leaseRunId),
        isNull(tasks.deletedAt),
        eq(tasks.paused, false),
        eq(schema.projects.paused, false),
        exists(db.select({ one: sql`1` }).from(reviews).where(and(verdictForSubmission(db), eq(reviews.verdict, 'approved'))))
      ))
    for (const task of approved) {
      const approval = await this.#approvalFor(task)
      if (!approval) continue
      const type = task.rebaseOnly ? 'approval_carried' : 'review_approved'
      await this.#once(task.id, () => this.#settle(task.id, { event: { type, humanCheckOpen: approval.criteria.some(v => v.met === null) }, detail: { event: type, headSha: task.headSha } }, 'agent_review'))
    }
  }

  // One bad row mustn't end the pass for the rest
  async #once(taskId: string, work: () => Promise<void>): Promise<void> {
    if (this.#busy.has(taskId)) return
    this.#busy.add(taskId)
    try {
      await work()
    } catch (error) {
      console.error(`Merge check for task ${taskId} failed`, error)
      if (isTransient(error)) this.#retry.later(taskId)
    } finally {
      this.#busy.delete(taskId)
    }
  }

  #advanceOnce(task: TaskRow, project: ProjectRow): Promise<void> {
    return this.#once(task.id, () => this.#advance(task, project))
  }

  #approvalFor(task: { id: string, headSha: string | null }) {
    return latestApproval(this.#d.db, task.id, task.headSha!)
  }

  // Gathers the facts for core's gate check from GitHub and the database. A
  // caller that has just read the PR and its checks passes them in.
  async gates(task: TaskRow, project: ProjectRow, read?: { pr: PullRequest, checks: CheckResult[] }, github: GateReads = this.#d.github): Promise<GateReport> {
    const { db } = this.#d
    const pr = read?.pr ?? await github.getPullRequest(project.repository, task.prNumber!)
    const checks = read?.checks ?? await github.checks(project.repository, pr.headSha)
    const required = project.requiredChecks
    const requiredPassing = requiredChecks(required, checks).passed.map(c => ({ name: c.name, url: c.url }))
    const approval = await this.#approvalFor(task)
    return {
      pr,
      checks,
      requiredPassing,
      approvalRunId: approval?.runId ?? null,
      facts: {
        approvalIsForHeadCommit: approval !== null && approval.headSha === pr.headSha,
        requiredChecksPassed: requiredPassing.length === required.length,
        evidenceComplete: (await evidenceState(db, task)).missing.length === 0,
        mergeable: pr.mergeable === true && pr.state === 'open'
      }
    }
  }

  async #advance(task: TaskRow, project: ProjectRow): Promise<void> {
    const { db, github } = this.#d
    const baseBranch = await taskBase(db, task, project)
    const pr = await github.getPullRequest(project.repository, task.prNumber!)
    this.#retry.clear(task.id)

    if (pr.merged) {
      // Merged outside Corral (or an earlier ambiguous merge did go through)
      await this.#recordMerged(task.id, pr)
      return
    }
    if (pr.state === 'closed') {
      await this.#settle(task.id, { event: { type: 'fail', reason: `PR #${pr.number} was closed on GitHub without merging` }, detail: { event: 'pr_closed' } })
      return
    }

    if (pr.headSha !== task.headSha) {
      await this.#headMoved(task, pr)
      return
    }
    if (task.branchUpdateRequested) {
      // GitHub hasn't shown the new head yet. Merging now would only be refused
      if (this.#now().getTime() - task.updatedAt.getTime() >= REBASE_WAIT_MS) await this.#clearBaseUpdate(task.id)
      return
    }

    const checks = await github.checks(project.repository, pr.headSha)
    const { failed, pending } = requiredChecks(project.requiredChecks, checks)
    if (failed.length > 0) {
      if (await this.#reruns.judge(project.repository, pr.headSha, failed) === 'waiting') {
        this.#ciPoll.later(task.id)
        return
      }
      await this.#settle(task.id, await ciFailed(db, task.id, failed, pr.headSha, 'CI failed on this commit; please fix and report pr_updated.'))
      return
    }
    if (pending.length > 0) {
      this.#ciPoll.later(task.id) // waiting on CI: a cheap poll, never an agent
      return
    }
    this.#ciPoll.clear(task.id)

    if (pr.mergeable === null) return // GitHub is still computing mergeability
    if (pr.mergeableState === 'behind') {
      await this.#updateBase(task, project, pr, baseBranch)
      return
    }
    if (pr.mergeable === false) {
      await this.#settle(task.id, { event: { type: 'base_conflict', approvedHeadSha: pr.headSha }, detail: { event: 'base_conflict', mergeableState: pr.mergeableState },
        comment: `GitHub reports this branch can’t be merged (${pr.mergeableState ?? 'conflict'}). ${rebaseInstruction(baseBranch)}` })
      return
    }

    const report = await this.gates(task, project, { pr, checks })
    const failedGates = failedMergeGates(report.facts)
    if (failedGates.length > 0) {
      // Not yet; the next tick looks again. The audit says why, once per commit
      if (this.#gatesNoted.get(task.id) !== pr.headSha) {
        this.#gatesNoted.set(task.id, pr.headSha)
        await appendAudit(db, { projectId: project.id, taskId: task.id, actor: SERVER_ACTOR }, auditEvent('merge.gates_failed', { pr: pr.number, headSha: pr.headSha, gates: failedGates }))
      }
      return
    }
    this.#gatesNoted.delete(task.id)
    await db.update(tasks).set({ gateChecks: report.requiredPassing }).where(eq(tasks.id, task.id))
    await this.merge(task.id, project, report)
  }

  // The base moved on: ask GitHub to rebase onto it, no local git needed. The
  // flag goes first: GitHub moves the head before updateBranch returns, and a
  // pass that saw the new head unflagged would discard the approval.
  async #updateBase(task: TaskRow, project: ProjectRow, pr: PullRequest, baseBranch: string): Promise<void> {
    const { db, github } = this.#d
    const [flagged] = await db.update(tasks).set({ branchUpdateRequested: true, updatedAt: this.#now() })
      .where(and(eq(tasks.id, task.id), eq(tasks.status, 'ready_to_merge'), eq(tasks.headSha, pr.headSha), eq(tasks.branchUpdateRequested, false)))
      .returning({ id: tasks.id })
    if (!flagged) return
    let updated: boolean
    try {
      updated = await github.updateBranch(project.repository, pr, pr.headSha)
    } catch (error) {
      // A timeout may have gone through: the flag waits for the new head
      if (!isTransient(error)) await this.#clearBaseUpdate(task.id)
      throw error
    }
    if (updated) {
      await appendAudit(db, { projectId: project.id, taskId: task.id, actor: SERVER_ACTOR }, auditEvent('branch.update_requested', { pr: pr.number, headSha: pr.headSha }))
    } else {
      await this.#settle(task.id, { event: { type: 'base_conflict', approvedHeadSha: pr.headSha }, detail: { event: 'base_conflict' },
        comment: `The base branch \`${baseBranch}\` has moved and the update conflicts with this branch. ${rebaseInstruction(baseBranch)}` })
    }
  }

  async #clearBaseUpdate(taskId: string): Promise<void> {
    await this.#d.db.update(tasks).set({ branchUpdateRequested: false, updatedAt: this.#now() }).where(eq(tasks.id, taskId))
  }

  // The branch head changed under us: a mechanical base update keeps the
  // approval (R7 default); any other commit goes back for a fresh review.
  // Decided on the locked row: the pass's copy may be from before the request.
  async #headMoved(task: TaskRow, pr: PullRequest): Promise<void> {
    const { db } = this.#d
    let needsReview = false
    await db.transaction(async (tx) => {
      const locked = await lockTask(tx, task.id)
      if (locked.task.status !== 'ready_to_merge' || locked.task.headSha === pr.headSha) return
      const from = locked.task.headSha!
      const approval = locked.task.branchUpdateRequested ? await latestApproval(tx, task.id, from) : null
      const kept = Boolean(approval)
      if (approval) {
        await carryApproval(tx, task, approval, { headSha: pr.headSha, summary: `${approval.summary}\n\n(Approval carried over a base-branch update from ${shortSha(from)} to ${shortSha(pr.headSha)}; CI runs again.)`, author: SERVER_ACTOR })
      }
      await tx.update(tasks).set({ headSha: pr.headSha, branchUpdateRequested: false, updatedAt: this.#now() }).where(eq(tasks.id, task.id))
      await appendAudit(tx, { projectId: task.projectId, taskId: task.id, actor: SERVER_ACTOR }, auditEvent('branch.head_moved', { from, to: pr.headSha, approvalKept: kept }))
      if (!kept) {
        await applyTransition(tx, locked.task, locked.project, { type: 'head_moved' }, SERVER_ACTOR, { event: 'head_moved', headSha: pr.headSha })
        needsReview = true
      }
    })
    await this.#publish(task.id)
    if (needsReview) this.#d.wake([task.id])
  }

  // flows.md step 9. Re-reads the PR when GitHub's answer is ambiguous, and
  // never marks Merged without seeing it merged. The task's row stays locked
  // from the last check through to recording the result, as a delivery's does, so
  // a human's veto either lands before the merge is asked for and stops it, or
  // waits for the merge and finds the task Merged.
  async merge(taskId: string, project: ProjectRow, report: GateReport): Promise<void> {
    const { db, github } = this.#d
    const { pr } = report
    let retryLater = false
    let clearAttempts = false
    const merged = await db.transaction(async (tx) => {
      const locked = await lockLiveTask(tx, taskId)
      if (!locked || !this.#mayMerge(locked.task, locked.project, pr)) return false
      // A task PR can be based on a delivery branch, so it takes that delivery's writer
      // lock like any other write there: a rebase can't start during the merge.
      // A later pass merges it, once the rebase is done.
      if (locked.task.parentId) {
        await tx.select({ id: schema.deliveries.id }).from(schema.deliveries).where(eq(schema.deliveries.id, locked.task.parentId)).for('update')
        if (await activeRebase(tx, locked.task.parentId)) return false
      }
      let result: { merged: boolean, sha: string | null, message: string }
      try {
        result = await github.merge(project.repository, pr.number, project.mergeMethod, pr.headSha)
      } catch (error) {
        // Ambiguous (timeout, 5xx): look before deciding anything
        const again = await github.getPullRequest(project.repository, pr.number).catch(() => null)
        if (again?.merged) return this.#recordMergedIn(tx, locked, again, report.facts)
        // Pinned to the commit and re-read, so trying again is safe. Only a
        // real answer from GitHub counts against the task.
        if (isTransient(error)) {
          console.warn(`Merging task ${taskId} failed; trying again later`, error)
          retryLater = true
          return false
        }
        const attempt = this.#attempts.next(taskId, pr.headSha)
        if (attempt >= MAX_MERGE_ATTEMPTS) {
          await applyTransition(tx, locked.task, locked.project, { type: 'fail', reason: `GitHub merge failed ${attempt} times and retrying isn't safe: ${errorText(error)}` }, SERVER_ACTOR, { event: 'merge_failed' })
          await triageCap(tx, taskId, true)
          clearAttempts = true
        }
        return false
      }
      if (result.merged) {
        const seen = await github.getPullRequest(project.repository, pr.number)
        if (!seen.merged) return false // GitHub said merged but doesn't show it yet; next tick re-reads
        return this.#recordMergedIn(tx, locked, { ...seen, mergeCommitSha: result.sha ?? seen.mergeCommitSha }, report.facts)
      }
      // A plain refusal (405/409): the head moved or a check turned red. The
      // next tick re-evaluates from live state.
      const attempt = this.#attempts.next(taskId, pr.headSha)
      await appendAudit(tx, { projectId: project.id, taskId, actor: SERVER_ACTOR }, auditEvent('merge.refused', { pr: pr.number, message: result.message, attempt }))
      if (attempt >= MAX_MERGE_ATTEMPTS) {
        await applyTransition(tx, locked.task, locked.project, { type: 'fail', reason: `GitHub refused the merge ${attempt} times: ${result.message}` }, SERVER_ACTOR, { event: 'merge_failed' })
        await triageCap(tx, taskId, true)
        clearAttempts = true
      }
      return false
    })
    if (merged) this.#forget(taskId)
    else {
      if (retryLater) this.#retry.later(taskId)
      if (clearAttempts) this.#attempts.clear(taskId)
    }
    await this.#publish(taskId)
    if (merged) await this.cleanup(taskId)
  }

  // The last check before GitHub is asked to merge, on the locked rows: the
  // pass read the task a while ago, and anything may have vetoed it since
  #mayMerge(task: TaskRow, project: ProjectRow, pr: PullRequest): boolean {
    return !this.#d.gate.halted && task.status === 'ready_to_merge' && !task.leaseRunId && !task.paused && !task.deletedAt && !project.paused && task.headSha === pr.headSha
  }

  // GitHub shows a PR merged that Corral didn't merge just now
  async #recordMerged(taskId: string, pr: PullRequest): Promise<void> {
    const merged = await this.#d.db.transaction(async (tx) => {
      const locked = await lockTask(tx, taskId)
      if (locked.task.status === 'merged') return false
      if (MERGED_OUTSIDE_FROM.includes(locked.task.status)) return this.#recordMergedIn(tx, locked, pr, null)
      // A human sent it back in the meantime. The work has landed all the same,
      // so a developer must not start on it: the human decides what's next.
      if (!locked.task.leaseRunId) {
        await applyTransition(tx, locked.task, locked.project, { type: 'block', reason: `PR #${pr.number} merged on GitHub after this task left Ready to merge` }, SERVER_ACTOR, { event: 'merged_after_veto' })
      }
      return false
    })
    this.#forget(taskId)
    await this.#publish(taskId)
    if (merged) await this.cleanup(taskId)
  }

  #forget(taskId: string): void {
    this.#attempts.clear(taskId)
    this.#ciPoll.clear(taskId)
    this.#retry.clear(taskId)
    this.#gatesNoted.delete(taskId)
  }

  // `gates` are the facts Corral merged on; null means it may not have merged it
  async #recordMergedIn(tx: Executor, locked: { task: TaskRow, project: ProjectRow }, pr: PullRequest, gates: MergeGateFacts | null): Promise<true> {
    const detail = { pr: pr.number, mergeCommitSha: pr.mergeCommitSha }
    const merge = { commitSha: pr.mergeCommitSha, at: this.#now() }
    // Core re-checks the gates; GitHub has already confirmed the merge, so
    // the facts describe the merged commit
    if (gates) await recordTaskMerged(tx, locked, { type: 'merged', gates: { ...gates, mergeable: true } }, { event: 'merged', ...detail }, merge)
    else await recordTaskMerged(tx, locked, { type: 'merged_outside' }, { event: 'merged', ...detail, outside: true }, merge)
    return true
  }

  // flows.md step 10: the runner removes the worktrees, keeping any with
  // uncommitted changes and flagging them
  async cleanup(taskId: string): Promise<void> {
    const { db, runner } = this.#d
    try {
      const [row] = await db.select({ task: tasks, project: schema.projects }).from(tasks)
        .innerJoin(schema.projects, eq(schema.projects.id, tasks.projectId)).where(eq(tasks.id, taskId))
      if (!row) return
      const result = await runner.cleanupWorktrees({ kind: 'cleanup_worktrees', repository: row.project.repository, taskId })
      await appendAudit(db, { projectId: row.project.id, taskId, actor: SERVER_ACTOR }, auditEvent('worktrees.cleaned', result))
      if (result.kept.length > 0) {
        await addCommentWithTransition(db, taskId, { body: `The runner kept a worktree with uncommitted changes: ${result.kept.join(', ')}. Remove it by hand when you're done with it.` }, SERVER_ACTOR)
      }
    } catch (error) {
      console.error(`Worktree cleanup for task ${taskId} failed`, error)
    }
  }

  // Human review → Ready to merge (design/inbox.md "Approve and merge").
  // The human's part ends here; CI, the gates and the merge follow in the
  // background, and any failure sends the task back like any other.
  // Approving confirms the task's human checks (D28) and records them as worded
  // now. `shown` are the ones the human had on screen: a check added or reworded
  // since is never confirmed unseen.
  async humanApprove(taskId: string, actor: Actor, note?: string, shown?: ShownHumanCheck[]): Promise<void> {
    const { db } = this.#d
    await db.transaction(async (tx) => {
      const { task, project } = await lockTask(tx, taskId)
      if (task.type === 'design') throw new ApiFailure(409, { code: 'conflict', constraint: 'approve_design_version' })
      const checks = await heldHumanChecks(tx, taskId)
      if (unseenHumanChecks(checks, shown)) throw new ApiFailure(409, { code: 'conflict', constraint: 'human_checks_unconfirmed' })
      await applyTransition(tx, task, project, { type: 'human_approve' }, actor, { event: 'human_approve', headSha: task.headSha, ...(checks.length > 0 && { confirmedChecks: checks.map(c => ({ id: c.id, text: c.text })) }) })
      if (note?.trim()) await addCommentWithTransition(tx, taskId, { body: note.trim() }, actor)
    })
    await this.#publish(taskId)
    const [row] = await db.select({ task: tasks, project: schema.projects }).from(tasks)
      .innerJoin(schema.projects, eq(schema.projects.id, tasks.projectId)).where(eq(tasks.id, taskId))
    // A spike is finished once approved (D19): there's no PR to merge
    if (row?.task.status === 'merged') void this.cleanup(taskId)
    else if (row && !this.#d.gate.halted && row.task.prNumber && row.task.headSha) void this.#advanceOnce(row.task, row.project)
  }

  async #settle(taskId: string, change: ServerChange, from?: TaskStatus): Promise<void> {
    if (!await settleTask(this.#d.db, taskId, change, from)) return
    const task = await this.#publish(taskId)
    if (task && (task.status === 'ready' || task.status === 'agent_review')) this.#d.wake([taskId])
  }

  async #publish(taskId: string) {
    const [task] = await loadTasks(this.#d.db, [taskId])
    if (task) this.#d.events.publish({ type: 'task.updated', task })
    if (task?.status === 'merged') {
      const dependents = await publishDependents(this.#d.db, this.#d.events, taskId)
      this.#d.wake(dependents)
    }
    return task
  }
}
