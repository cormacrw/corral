import type { DeliveryPrDetail } from '@corral/contracts'
import { boardComplete, errorText, SERVER_ACTOR } from '@corral/core'
import { schema, type Database, type DeliveryRow, type ProjectRow } from '@corral/db'
import { and, asc, eq, isNotNull, ne } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { failedCheckLine, requiredChecks } from './checks.ts'
import { CiReruns } from './ci-reruns.ts'
import { publishDeliveryDependents } from './dependent-tasks.ts'
import { openDeliveryFix } from './delivery-fixes.ts'
import { awaitsReview } from './delivery-review.ts'
import { publishDelivery } from './deliveries.ts'
import type { EventBus } from './events.ts'
import { isTransient, type CheckResult, type GitHubClient, type PullRequest } from './github.ts'
import { activeRebase, recordSyncFailure } from './operations.ts'
import { deliveryBoard } from './parents.ts'
import { Backoff, HeadAttempts, LONGEST_POLL_MS, MAX_MERGE_ATTEMPTS, RETRY_MAX_MS } from './retries.ts'
import { endActiveRuns } from './run-lifecycle.ts'
import type { RunnerHub } from './runner-hub.ts'

const { deliveries, projects, runs } = schema

// How often a delivery that isn't merging is looked at, and one waiting on CI at
// first and at most: only a hand merge, a close or a moved head can matter
const IDLE_POLL_MS = LONGEST_POLL_MS
const CI_POLL_MS = 30_000
// After GitHub or the runner failed to answer
const RETRY_MS = 30_000

// flows.md §4 steps 6–7. An approved delivery PR must sit on top of the target
// branch, which the synchronizer sees to in the integration pass before this
// one, then waits for its gates and squash-merges: one commit on the target
// branch, whatever the project's method for task PRs. `mergeable_state` only
// says `behind` when branch protection requires it, so this compares commits.
interface DeliveryMergeDeps {
  db: Database
  events: EventBus
  github: GitHubClient
  runner: RunnerHub
  gate: { readonly halted: boolean }
  now: () => Date
  wake: (taskIds: string[]) => void
  // A delivery PR's head moved while it wasn't waiting on Corral's own rebase
  headMoved: (parentId: string) => Promise<void>
}

export class DeliveryMerger {
  #d: DeliveryMergeDeps
  #attempts = new HeadAttempts()
  #poll: Backoff
  #retry: Backoff
  #reruns: CiReruns
  // Deliveries being advanced right now: a slow pass can overlap the next one
  #busy = new Set<string>()

  constructor(deps: DeliveryMergeDeps) {
    this.#d = deps
    this.#poll = new Backoff(CI_POLL_MS, IDLE_POLL_MS, () => this.#now())
    this.#retry = new Backoff(RETRY_MS, RETRY_MAX_MS, () => this.#now())
    this.#reruns = new CiReruns(deps.github, () => this.#now())
  }

  #now(): Date {
    return this.#d.now()
  }

  get inFlight(): number {
    return this.#busy.size
  }

  // Every state is read, so a PR merged by hand on GitHub still counts
  async tick(): Promise<void> {
    if (this.#d.gate.halted || !this.#d.runner.online) return
    const open = await this.#d.db.select({ delivery: deliveries, project: projects }).from(deliveries)
      .innerJoin(projects, eq(projects.id, deliveries.projectId))
      .where(and(ne(deliveries.reviewState, 'merged'), isNotNull(deliveries.prNumber), eq(projects.paused, false)))
      .orderBy(asc(deliveries.updatedAt))
    for (const { delivery, project } of open) {
      if (this.#d.gate.halted) return
      if (this.#busy.has(delivery.id) || !this.#poll.due(delivery.id) || !this.#retry.due(delivery.id)) continue
      this.#busy.add(delivery.id)
      try {
        await this.#advance(delivery, project)
      } catch (error) {
        console.error(`Merge check for delivery ${delivery.id} failed`, error)
        if (isTransient(error)) this.#retry.later(delivery.id)
      } finally {
        this.#busy.delete(delivery.id)
      }
    }
  }

  async #advance(delivery: DeliveryRow, project: ProjectRow): Promise<void> {
    const { db, github } = this.#d
    const pr = await github.getPullRequest(project.repository, delivery.prNumber!)
    this.#retry.clear(delivery.id)
    if (pr.merged) return this.#recordMerged(delivery, project, pr)
    if (pr.state === 'closed') {
      if (delivery.reviewState !== 'open') await this.#closed(delivery, project)
      return this.#poll.later(delivery.id)
    }
    if (delivery.reviewState !== 'ready_to_merge') {
      // The reconcile pass only reads PRs that may need a review started
      if (pr.headSha !== delivery.prHeadSha && !awaitsReview(delivery)) await this.#d.headMoved(delivery.id)
      return this.#poll.later(delivery.id)
    }
    this.#poll.clear(delivery.id)

    if (pr.headSha !== delivery.prHeadSha) {
      // Any other new head starts a fresh review
      await this.#d.headMoved(delivery.id)
      return
    }
    if (await activeRebase(db, delivery.id)) return this.#poll.later(delivery.id)

    // Before CI: its result would be for a stale base, and GitHub doesn't
    // run pull_request workflows while a PR conflicts
    if (await github.behindBy(project.repository, project.defaultBranch, pr.headSha) > 0) return this.#poll.later(delivery.id)
    if (pr.mergeable === false) {
      // Up to date and still unmergeable: no rebase can fix that
      if (delivery.syncError) return this.#poll.later(delivery.id)
      await recordSyncFailure(db, project, delivery.id, 'GitHub reports the task\'s PR can\'t merge, though it is up to date with the target branch', this.#now())
      await publishDelivery(db, this.#d.events, delivery.id)
      return this.#poll.later(delivery.id)
    }

    const { failed, pending } = requiredChecks(project.requiredChecks, await github.checks(project.repository, pr.headSha))
    if (failed.length > 0) {
      if (await this.#reruns.judge(project.repository, pr.headSha, failed) === 'waiting') return this.#poll.later(delivery.id)
      return this.#ciFailed(delivery, project, failed)
    }
    if (pending.length > 0) return this.#poll.later(delivery.id)
    if (pr.mergeable === null) return // GitHub is still computing mergeability

    await this.#merge(delivery, project, pr)
  }

  // Writes the delivery's next state unless a task or human action changed it
  async #leave(delivery: DeliveryRow, project: ProjectRow, reviewState: DeliveryRow['reviewState'], values: Partial<DeliveryRow>, detail: DeliveryPrDetail, from: NonNullable<DeliveryRow['reviewState']> = 'ready_to_merge'): Promise<boolean> {
    const { db } = this.#d
    const [moved] = await db.update(deliveries).set({ reviewState, ...values, updatedAt: this.#now() })
      .where(and(eq(deliveries.id, delivery.id), eq(deliveries.reviewState, from))).returning({ id: deliveries.id })
    if (!moved) return false
    await appendAudit(db, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, ...detail }))
    await publishDelivery(db, this.#d.events, delivery.id)
    return true
  }

  // flows.md §4: closed without merging goes back to `open`, from any state,
  // and reopening restarts integration review. A review of it has nothing left
  // to report on; a run ended here stops at the runner's next heartbeat.
  async #closed(delivery: DeliveryRow, project: ProjectRow): Promise<void> {
    const left = await this.#leave(delivery, project, 'open', { approvedHeadSha: null, approvedBaseSha: null }, { event: 'closed' }, delivery.reviewState!)
    if (!left) return
    await this.#d.db.transaction(tx => endActiveRuns(tx, eq(runs.parentId, delivery.id), { state: 'interrupted', error: 'The task\'s PR closed' }, this.#now()))
  }

  // Like a task's CI failure, but on the delivery: a developer run under the writer
  // lock, which holds the delivery here until its candidate is published (D29)
  async #ciFailed(delivery: DeliveryRow, project: ProjectRow, failed: CheckResult[]): Promise<void> {
    const { db, events } = this.#d
    const lines = failed.map(failedCheckLine).join('; ')
    const fix = await db.transaction(async (tx) => {
      // The pass's copy may be old: one failure makes one fix
      const [locked] = await tx.select().from(deliveries).where(eq(deliveries.id, delivery.id)).for('update')
      if (locked?.reviewState !== 'ready_to_merge' || locked.prHeadSha !== delivery.prHeadSha || locked.syncError) return null
      return openDeliveryFix(tx, project, locked, { fix: 'ci', brief: `CI failed on the task's PR. ${lines}`, headSha: delivery.prHeadSha!, checks: failed.map(c => ({ name: c.name, url: c.url })) }, SERVER_ACTOR, this.#now())
    })
    if (!fix) return
    await appendAudit(db, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'ci_failed', summary: lines }))
    await publishDelivery(db, events, delivery.id)
    this.#d.wake([])
  }

  // Never records a merge without GitHub showing it, as for tasks. The lock
  // keeps a task from joining the board while GitHub is merging.
  async #merge(delivery: DeliveryRow, project: ProjectRow, pr: PullRequest): Promise<void> {
    const { db, github } = this.#d
    let failure: string | null
    let transient = false
    let attempted = false
    try {
      failure = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(deliveries).where(eq(deliveries.id, delivery.id)).for('update')
        const [current] = await tx.select({ paused: projects.paused }).from(projects).where(eq(projects.id, project.id))
        if (this.#d.gate.halted || current?.paused !== false || locked?.reviewState !== 'ready_to_merge' || locked.prHeadSha !== pr.headSha || await activeRebase(tx, delivery.id) || !boardComplete(await deliveryBoard(tx, delivery.id))) return null
        // CI passed on an older target. The next pass waits for the rebase.
        if (await github.behindBy(project.repository, project.defaultBranch, pr.headSha) > 0) return null
        attempted = true
        const result = await github.merge(project.repository, pr.number, 'squash', pr.headSha)
        return result.merged ? null : result.message
      })
    } catch (error) {
      failure = errorText(error)
      transient = isTransient(error)
    }
    if (!attempted) return
    const again = await github.getPullRequest(project.repository, pr.number).catch(() => null)
    if (again?.merged) return this.#recordMerged(delivery, project, again)
    if (failure === null) return
    // Pinned to the commit and re-read, so trying again is safe. Only a real
    // answer from GitHub counts towards handing it back.
    if (transient) return this.#retry.later(delivery.id)
    const attempt = this.#attempts.next(delivery.id, pr.headSha)
    await appendAudit(db, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('merge.refused', { parentId: delivery.id, pr: pr.number, message: failure, attempt }))
    if (attempt < MAX_MERGE_ATTEMPTS) return
    // Approving again retries the merge
    this.#attempts.clear(delivery.id)
    await this.#leave(delivery, project, 'human_review', {}, { event: 'merge_refused', summary: failure })
  }

  async #recordMerged(delivery: DeliveryRow, project: ProjectRow, pr: PullRequest): Promise<void> {
    const { db, events, github, runner } = this.#d
    const recorded = await db.transaction(async (tx) => {
      const [locked] = await tx.select({ reviewState: deliveries.reviewState }).from(deliveries).where(eq(deliveries.id, delivery.id)).for('update')
      if (!locked || locked.reviewState === 'merged') return false
      await tx.update(deliveries).set({ reviewState: 'merged', mergeCommitSha: pr.mergeCommitSha, mergedAt: this.#now(), prHeadSha: pr.headSha, syncError: null, updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
      await endActiveRuns(tx, eq(runs.parentId, delivery.id), { state: 'interrupted', error: 'The task\'s PR merged' }, this.#now())
      await appendAudit(tx, { projectId: project.id, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'merged', pr: pr.number, mergeCommitSha: pr.mergeCommitSha }))
      return true
    })
    if (!recorded) return
    this.#attempts.clear(delivery.id)
    this.#poll.clear(delivery.id)
    this.#retry.clear(delivery.id)
    await publishDelivery(db, events, delivery.id)
    this.#d.wake(await publishDeliveryDependents(db, events, delivery.id))
    await github.deleteBranch(project.repository, delivery.branch!).catch(error => console.error(`Deleting ${delivery.branch} failed`, error))
    await runner.cleanupWorktrees({ kind: 'cleanup_worktrees', repository: project.repository, parentId: delivery.id })
      .catch(error => console.error(`Worktree cleanup for delivery ${delivery.id} failed`, error))
  }
}
