import type { DeliveryReviewActionInput } from '@corral/contracts'
import { unseenHumanChecks } from './human-checks.ts'
import { APPROVED_STATES, boardComplete, isPrFree, isUuid, richTextToMarkdown, SERVER_ACTOR, shortSha, taskRef, type Actor } from '@corral/core'
import { schema, type Database, type DeliveryRow, type Executor, type ProjectRow, type TaskRow } from '@corral/db'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { prToLand } from './delivery-sql.ts'
import { answerDeliveryDecision } from './delivery-fixes.ts'
import { approvalSnapshot, awaitsReview, humanCriteria, humanObligations } from './delivery-review.ts'
import { publishDelivery } from './deliveries.ts'
import { ApiFailure, notFound, requireHuman } from './errors.ts'
import type { EventBus } from './events.ts'
import { commitUrl, type GitHubClient, type PullRequest } from './github.ts'
import { activeRebase, deferredConflicts, retrySync } from './operations.ts'
import { deliveryBoard } from './parents.ts'
import { Backoff, LONGEST_POLL_MS } from './retries.ts'
import { endActiveRuns } from './run-lifecycle.ts'
import { loadTask } from './task-views.ts'
import { createFixTask } from './tasks.ts'

const { deliveries, projects, runs, tasks } = schema

// Whether this PR needs integration review to start: it's waiting for one, or
// its head moved
const reviewDue = (delivery: DeliveryRow, pr: PullRequest): boolean => awaitsReview(delivery) || delivery.prHeadSha !== pr.headSha

// How often a PR closed without merging is read, in case it's reopened
const CLOSED_POLL_MS = LONGEST_POLL_MS

// Only a human acts on a task's PR, and IDs come from URLs
function refuseUnlessHuman(parentId: string, actor: Actor): void {
  if (!isUuid(parentId)) throw notFound()
  requireHuman(actor, () => new ApiFailure(409, { code: 'conflict', constraint: 'human_only' }))
}

interface DeliveryPullRequestsDeps {
  db: Database
  events: EventBus
  github: GitHubClient
  // Where people open Corral, for links in PR bodies
  publicUrl: string
  now: () => Date
}

// A task's own PR (D22, D27): opening it, starting integration review when its
// head moves, and the human's approval or change request
export class DeliveryPullRequests {
  #d: DeliveryPullRequestsDeps
  #closedPoll: Backoff

  constructor(deps: DeliveryPullRequestsDeps) {
    this.#d = deps
    this.#closedPoll = new Backoff(CLOSED_POLL_MS, CLOSED_POLL_MS, () => this.#now())
  }

  #now() { return this.#d.now() }

  // The scheduler already serializes passes. GitHub is read outside the
  // transaction, so a slow call holds no lock on the delivery; the row lock then
  // rechecks everything against task additions and concurrent review reports.
  // Only a delivery with no PR yet, or waiting for its fix work, can need a review
  // started here. The merge pass watches the head of every other PR.
  async reconcile(): Promise<void> {
    const { db } = this.#d
    const candidates = await db.select({ delivery: deliveries, project: projects }).from(deliveries)
      .innerJoin(projects, eq(projects.id, deliveries.projectId))
      .where(and(
        prToLand(deliveries),
        eq(projects.paused, false),
        or(isNull(deliveries.prNumber), inArray(deliveries.reviewState, ['open', 'changes_requested']))
      ))
    for (const { delivery, project } of candidates) {
      if (!this.#closedPoll.due(delivery.id)) continue
      // One delivery's GitHub trouble mustn't stop the others
      await this.#startReview(delivery, project).catch(error => console.error(`Delivery PR ${delivery.id}:`, error))
    }
  }

  // The merge pass saw a delivery PR's head move
  async headMoved(parentId: string): Promise<void> {
    const [row] = await this.#d.db.select({ delivery: deliveries, project: projects }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId)).where(eq(deliveries.id, parentId))
    if (row) await this.#startReview(row.delivery, row.project)
  }

  async #startReview(candidate: DeliveryRow, project: ProjectRow): Promise<void> {
    const { db, github } = this.#d
    const board = await deliveryBoard(db, candidate.id)
    if (!boardComplete(board) || await activeRebase(db, candidate.id)) return
    // Safe to repeat if what follows fails: the next pass finds the open PR
    let openedFresh = false
    let pr: PullRequest
    if (candidate.prNumber) {
      pr = await github.getPullRequest(project.repository, candidate.prNumber)
    } else {
      const existing = await github.findOpenPullRequest(project.repository, candidate.branch!)
      if (existing) {
        pr = existing
      } else {
        pr = await github.openPullRequest(project.repository, {
          head: candidate.branch!, base: project.defaultBranch, title: candidate.title,
          body: await this.#body(db, candidate, board, project)
        })
        openedFresh = true
      }
    }
    if (pr.state !== 'open' || pr.merged) return this.#closedPoll.later(candidate.id)
    this.#closedPoll.clear(candidate.id)
    if (!reviewDue(candidate, pr)) return
    // A PR read just after Corral's own push can still show the old head, and
    // a CI fix is on top of the target, so the behind check below can't tell
    if (candidate.prHeadSha && candidate.prHeadSha !== pr.headSha && APPROVED_STATES.includes(candidate.reviewState) && await github.branchHead(project.repository, candidate.branch!) === candidate.prHeadSha) return
    // Review starts from a head on top of the target branch: the
    // synchronizer's pass rebases it, and this one comes back. A conflict
    // between these same commits is resolved once approved, so review doesn't
    // wait for it; a moved target may have removed it, so that gets a rebase.
    if (await github.behindBy(project.repository, project.defaultBranch, pr.headSha) > 0) {
      const deferred = (await deferredConflicts(db, [candidate.id])).get(candidate.id)
      if (deferred?.expectedTargetSha !== pr.headSha || deferred.ontoSha !== await github.branchHead(project.repository, project.defaultBranch)) return
    }
    if (!openedFresh) await github.updatePullRequest(project.repository, pr.number, { body: await this.#body(db, candidate, board, project) })
    const changed = await db.transaction(async (tx) => {
      const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, candidate.id)).for('update')
      if (!delivery || delivery.reviewState === 'merged' || (delivery.prNumber && delivery.prNumber !== pr.number)) return false
      if (!reviewDue(delivery, pr) || await activeRebase(tx, delivery.id) || !boardComplete(await deliveryBoard(tx, delivery.id))) return false
      // Only the synchronizer moves an approved head and keeps approval, so
      // any other new head loses it. After the behind check: a PR read just
      // after Corral's own push can still show the old head, which is behind.
      if (delivery.prNumber && delivery.prHeadSha !== pr.headSha && APPROVED_STATES.includes(delivery.reviewState)) {
        const reason = 'The task\'s head moved without a reviewed rebase.'
        await tx.update(deliveries).set({ reviewState: 'open', approvedHeadSha: null, approvedBaseSha: null, updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
        await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'approval_invalidated', approvedHeadSha: delivery.approvedHeadSha, from: delivery.prHeadSha!, to: pr.headSha, ontoSha: null, operationId: null, resolutionTaskId: null, resolutionReview: null, reason, summary: `Approved ${shortSha(delivery.approvedHeadSha)}, head moved ${shortSha(delivery.prHeadSha)} to ${shortSha(pr.headSha)}. ${reason}` }))
      }
      // A moved delivery head invalidates approval, even if board membership
      // didn't change. Active runs on the old head are fenced by state.
      await endActiveRuns(tx, eq(runs.parentId, delivery.id), { state: 'interrupted', error: 'The task\'s PR changed' }, this.#now())
      await tx.update(deliveries).set({ prNumber: pr.number, prHeadSha: pr.headSha, approvedHeadSha: null, approvedBaseSha: null, reviewState: 'in_review', updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
      await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: delivery.prNumber ? 'review_started' : 'opened', prNumber: pr.number }))
      return true
    })
    if (changed) await this.publish(candidate.id)
  }

  async #body(db: Executor, delivery: DeliveryRow, board: TaskRow[], project: ProjectRow) {
    const criteria = await humanCriteria(db, board)
    const obligations = board.flatMap((t) => {
      const ref = taskRef(project.prefix, t.number)
      if (!isPrFree(t)) return []
      return [...t.humanReview ? [`- [ ] ${ref}: reviewed by a human`] : [], ...criteria.filter(c => c.taskId === t.id).map(c => `- [ ] ${ref}: ${c.text}`)]
    })
    return [richTextToMarkdown(delivery.description), '## Tasks and evidence', ...board.map((t) => {
      const ref = taskRef(project.prefix, t.number)
      return `- ${ref}: ${t.title}${t.prUrl ? ` ([PR](${t.prUrl}))` : t.mergeCommitSha ? ` ([${shortSha(t.mergeCommitSha)}](${commitUrl(project.repository, t.mergeCommitSha)}))` : ''} — [criteria and evidence](${this.#d.publicUrl}/tasks/${ref})`
    }), ...obligations.length ? ['## Human checks for task approval', 'Confirmed in Corral when approving the task, not on this list.', obligations.join('\n')] : []].join('\n\n')
  }

  async humanAction(parentId: string, input: DeliveryReviewActionInput, actor: Actor) {
    refuseUnlessHuman(parentId, actor)
    if (input.action === 'rebase') return this.retrySync(parentId, actor)
    if (input.action === 'decide') {
      await answerDeliveryDecision(this.#d.db, parentId, input, actor)
      await this.publish(parentId)
      return { ok: true }
    }
    let fixId: string | null = null
    // GitHub first, holding no lock; approving only moves the delivery on, and
    // the merge pass reads the head again under the lock
    const [found] = await this.#d.db.select({ delivery: deliveries, project: projects }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId)).where(eq(deliveries.id, parentId))
    if (!found) throw notFound()
    if (found.delivery.reviewState !== 'human_review' || found.delivery.prHeadSha !== input.headSha) throw new ApiFailure(409, { code: 'conflict', constraint: 'delivery_review_changed' })
    const pr = await this.#d.github.getPullRequest(found.project.repository, found.delivery.prNumber!)
    if (pr.headSha !== input.headSha || pr.state !== 'open' || pr.merged) throw new ApiFailure(409, { code: 'conflict', constraint: 'delivery_pr_changed' })
    // Read merge base from GitHub outside the transaction so no DB row lock is held across RPCs
    const snapshot = input.action === 'approve'
      ? await approvalSnapshot(this.#d.github, found.project, input.headSha)
      : { approvedHeadSha: null, approvedBaseSha: null }
    await this.#d.db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(eq(projects.id, found.project.id))
      const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
      if (!project || !delivery || delivery.reviewState !== 'human_review' || delivery.prHeadSha !== input.headSha || await activeRebase(tx, delivery.id) || !boardComplete(await deliveryBoard(tx, delivery.id))) throw new ApiFailure(409, { code: 'conflict', constraint: 'delivery_review_changed' })
      if (input.action === 'request_changes' && !input.text?.trim()) throw new ApiFailure(400, { code: 'invalid_input', issues: [{ message: 'Describe the changes needed' }] })
      // D27: flagged tasks and human checks are obligations of this approval.
      // Read under the delivery lock, so a later change to the board can't slip past.
      const required = await humanObligations(tx, await deliveryBoard(tx, delivery.id))
      const confirmedCriteria = input.confirmedCriteria ?? []
      const confirmedTasks = input.confirmedTasks ?? []
      if (input.action === 'approve' && required.some(r => (r.humanReview && !confirmedTasks.includes(r.taskId)) || r.humanChecks.some(id => !confirmedCriteria.includes(id)))) {
        throw new ApiFailure(409, { code: 'conflict', constraint: 'human_checks_unconfirmed' })
      }
      const checks = required.flatMap(r => r.checks)
      // Approving confirms what the review showed (D28), so a check reworded since is refused too
      if (input.action === 'approve' && unseenHumanChecks(checks, input.shownChecks)) throw new ApiFailure(409, { code: 'conflict', constraint: 'human_checks_unconfirmed' })
      await tx.update(deliveries).set({ reviewState: input.action === 'approve' ? 'ready_to_merge' : 'changes_requested', ...snapshot, updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
      if (input.action === 'request_changes') fixId = await createFixTask(tx, project, delivery.id, input.text!.trim(), actor)
      const [fix] = fixId ? await tx.select().from(tasks).where(eq(tasks.id, fixId)) : []
      await appendAudit(tx, { projectId: project.id, actor }, auditEvent('delivery.pr', { parentId, ...(fix && { fixTasks: [{ id: fix.id, ref: taskRef(project.prefix, fix.number), title: fix.title }] }), event: input.action === 'approve' ? 'human_approved' : 'human_changes_requested', headSha: input.headSha, summary: input.text ?? '', ...(input.action === 'approve' && { confirmedCriteria: required.flatMap(r => r.humanChecks), confirmedChecks: checks, confirmedTasks: required.filter(r => r.humanReview).map(r => r.taskId) }) }))
    })
    if (fixId) this.#d.events.publish({ type: 'task.created', task: await loadTask(this.#d.db, fixId) })
    await this.publish(parentId)
    return { ok: true }
  }

  // A failed synchronization, or a conflict from before they were automatic,
  // goes round the automatic path again
  async retrySync(parentId: string, actor: Actor) {
    refuseUnlessHuman(parentId, actor)
    await retrySync(this.#d.db, parentId, actor, this.#now())
    await this.publish(parentId)
    return { ok: true }
  }

  async publish(id: string) {
    await publishDelivery(this.#d.db, this.#d.events, id)
  }
}
