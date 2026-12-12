import type { DeliveryReviewReport, RunJob } from '@corral/contracts'
import { ACTIVE_RUN_STATES, boardComplete, isActiveRun, leaseExpiry, REVIEW_VERDICTS, SERVER_ACTOR, type Actor, type TargetFileChange } from '@corral/core'
import { schema, type Database, type Executor, type RunRow } from '@corral/db'
import { and, asc, desc, eq, gte, inArray, isNotNull, ne } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { hasCapacity } from './claim.ts'
import { readCiFailures } from './ci-output.ts'
import { checkRows, requiredChecks } from './checks.ts'
import { openDeliveryFix } from './delivery-fixes.ts'
import { approvalSnapshot, deliveryReviewContext, REVIEW_FAILED } from './delivery-review.ts'
import { publishDelivery } from './deliveries.ts'
import type { EventBus } from './events.ts'
import type { GitHubClient } from './github.ts'
import { activeOperation, activeRebase } from './operations.ts'
import { deliveryBoard } from './parents.ts'
import { deliveryReviewCiSection, deliveryReviewPrompt, findingsText, type DeliveryReviewCi } from './prompts.ts'
import { endRunIn } from './run-lifecycle.ts'
import { Backoff, LONGEST_POLL_MS } from './retries.ts'
import { workerJob } from './run-context.ts'

const { agents, deliveryReviewRounds, deliveries, projects, runs, taskIntegrationOperations: operations } = schema

// What fixes published since the last approval changed in files only the target
// changed, newest per file. A verdict of changes requested doesn't clear them.
async function unreviewedTargetFiles(tx: Executor, parentId: string): Promise<TargetFileChange[]> {
  const [approved] = await tx.select({ endedAt: runs.endedAt }).from(runs)
    .where(and(eq(runs.parentId, parentId), eq(runs.role, 'reviewer'), eq(runs.state, 'completed'), eq(runs.outcome, 'approved'))).orderBy(desc(runs.number)).limit(1)
  const published = await tx.select({ report: operations.fixReport }).from(operations)
    .where(and(eq(operations.parentId, parentId), eq(operations.state, 'succeeded'), isNotNull(operations.fix), approved?.endedAt ? gte(operations.updatedAt, approved.endedAt) : undefined))
    .orderBy(desc(operations.updatedAt))
  const files = new Map<string, TargetFileChange>()
  for (const { report } of published) {
    for (const file of report?.targetFiles ?? []) {
      if (!files.has(file.path)) files.set(file.path, file)
    }
  }
  return [...files.values()]
}

// A task PR's review waits for its required checks to settle, so the reviewer
// reads a result and a failure is found before the human approves. A check
// that hasn't appeared by CI_APPEAR_MS doesn't run on this PR, and one still
// running at CI_SETTLE_MS is left to the merge gate.
const CI_APPEAR_MS = 3 * 60_000
const CI_SETTLE_MS = 30 * 60_000
const CI_POLL_MS = 30_000

interface DeliveryReviewRunsDeps {
  db: Database
  events: EventBus
  github: GitHubClient
  now: () => Date
}

// Integration review runs on a task's PR (D23, D27): claiming one for a
// reviewer, what CI says, its verdict, and giving up after repeated failures
export class DeliveryReviewRuns {
  #d: DeliveryReviewRunsDeps
  // Per delivery in review: the head being watched, since when, and whether its
  // checks have settled. Lost on a restart, which only means reading again.
  #ci = new Map<string, { headSha: string, since: number, settled: boolean }>()
  #ciPoll: Backoff

  constructor(deps: DeliveryReviewRunsDeps) {
    this.#d = deps
    this.#ciPoll = new Backoff(CI_POLL_MS, LONGEST_POLL_MS, () => this.#now())
  }

  #now() { return this.#d.now() }

  // Reads CI for the task PRs waiting on a review, before any claim and with
  // no lock held. A claim takes only deliveries whose checks have settled.
  async refreshCi(): Promise<void> {
    const waiting = await this.#d.db.select({ id: deliveries.id, headSha: deliveries.prHeadSha, repository: projects.repository, required: projects.requiredChecks }).from(deliveries)
      .innerJoin(projects, eq(projects.id, deliveries.projectId))
      .where(and(eq(deliveries.reviewState, 'in_review'), isNotNull(deliveries.prHeadSha), eq(projects.paused, false)))
    for (const id of this.#ci.keys()) {
      if (!waiting.some(e => e.id === id)) this.#ci.delete(id)
    }
    const now = this.#now().getTime()
    for (const delivery of waiting) {
      let watch = this.#ci.get(delivery.id)
      if (watch?.headSha !== delivery.headSha) {
        watch = { headSha: delivery.headSha!, since: now, settled: delivery.required.length === 0 }
        this.#ci.set(delivery.id, watch)
        this.#ciPoll.clear(delivery.id)
      }
      if (watch.settled || !this.#ciPoll.due(delivery.id)) continue
      watch.settled = await this.#ciSettled(delivery.repository, watch.headSha, delivery.required, now - watch.since)
      if (watch.settled) this.#ciPoll.clear(delivery.id)
      else this.#ciPoll.later(delivery.id)
    }
  }

  async #ciSettled(repository: string, headSha: string, required: string[], age: number): Promise<boolean> {
    if (age >= CI_SETTLE_MS) return true
    // A read that fails is tried again on a later pass
    const found = await this.#d.github.checks(repository, headSha).catch(() => null)
    if (!found) return false
    const rows = checkRows(required, found)
    if (rows.some(c => c.conclusion === 'failure')) return true
    if (rows.some(c => c.conclusion === 'pending')) return false
    return !rows.some(c => c.conclusion === 'missing') || age >= CI_APPEAR_MS
  }

  #ciReady(parentId: string, headSha: string): boolean {
    const watch = this.#ci.get(parentId)
    return watch?.headSha === headSha && watch.settled
  }

  async claim(agentId: string, place: (tx: Executor) => Promise<string | null>): Promise<RunJob | null> {
    return this.#d.db.transaction(async (tx) => {
      const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')
      if (agent?.role !== 'reviewer' || !await hasCapacity(tx, agent, this.#now())) return null
      const candidates = await tx.select({ delivery: deliveries, project: projects }).from(deliveries)
        .innerJoin(projects, eq(projects.id, deliveries.projectId))
        .where(and(eq(deliveries.reviewState, 'in_review'), eq(projects.paused, false)))
        .orderBy(asc(deliveries.updatedAt)).for('update', { of: deliveries, skipLocked: true })
      for (const { delivery, project } of candidates) {
        const [live] = await tx.select({ id: runs.id }).from(runs).where(and(eq(runs.parentId, delivery.id), inArray(runs.state, [...ACTIVE_RUN_STATES]))).limit(1)
        if (!delivery.prHeadSha || !this.#ciReady(delivery.id, delivery.prHeadSha)) continue
        if (live || await activeRebase(tx, delivery.id) || !delivery.prHeadSha || !delivery.branch || !boardComplete(await deliveryBoard(tx, delivery.id))) continue
        // No reviewer runner free: the delivery stays in review for the next pass
        const runnerId = await place(tx)
        if (!runnerId) return null
        const [run] = await tx.insert(runs).values({ projectId: project.id, parentId: delivery.id, agentId, role: 'reviewer', runnerId, leaseEpoch: 1, leaseExpiresAt: leaseExpiry(this.#now()), headSha: delivery.prHeadSha, queuedAt: this.#now() }).returning()
        const context = await deliveryReviewContext(tx, delivery, project)
        const [last] = await tx.select({ id: runs.id, headSha: runs.headSha, summary: runs.summary, outcome: runs.outcome, findings: deliveryReviewRounds.findings }).from(runs)
          .leftJoin(deliveryReviewRounds, eq(deliveryReviewRounds.runId, runs.id))
          .where(and(eq(runs.parentId, delivery.id), eq(runs.role, 'reviewer'), eq(runs.state, 'completed'), inArray(runs.outcome, [...REVIEW_VERDICTS]), ne(runs.id, run!.id))).orderBy(desc(runs.number)).limit(1)
        const targetFiles = await unreviewedTargetFiles(tx, delivery.id)
        const fixes = last?.headSha ? await tx.select({ summary: runs.summary, kind: runs.fixKind }).from(runs).where(and(eq(runs.parentId, delivery.id), eq(runs.role, 'developer'), eq(runs.outcome, 'pr_updated'))).orderBy(desc(runs.number)).limit(5) : []
        return {
          ...workerJob(run!, agent.runtime, project), role: 'reviewer', baseBranch: project.defaultBranch,
          taskId: null, taskRef: null, parentId: delivery.id, branch: delivery.branch, headSha: delivery.prHeadSha,
          prompt: deliveryReviewPrompt({ agentName: agent.name, title: delivery.title, context, target: project.defaultBranch, headSha: delivery.prHeadSha, requiredChecks: project.requiredChecks, targetFiles, lastReview: last?.headSha ? { headSha: last.headSha, findings: last.findings ?? [], summary: last.summary ?? '', outcome: last.outcome!, fixes: fixes.map(f => f.summary ?? '').filter(Boolean) } : null })
        }
      }
      return null
    })
  }

  // Reads what CI says about the head under review, once the claim's
  // transaction is over. The reviewer leaves the gates to it (D26, D29).
  async addCiResult(job: RunJob, requiredNames: string[]): Promise<RunJob> {
    if (requiredNames.length === 0 || !job.headSha) return job
    const ci = await this.#ciResult(job.repository, job.headSha, requiredNames)
    return { ...job, prompt: `${job.prompt}\n\n${deliveryReviewCiSection(ci)}` }
  }

  async #ciResult(repository: string, headSha: string, required: string[]): Promise<DeliveryReviewCi> {
    // An unread CI result is said so in the prompt, not a failed claim
    const checks = await this.#d.github.checks(repository, headSha).catch(() => null)
    if (!checks) return { read: false, passed: [], pending: required, failures: [] }
    const { failed, passed, pending } = requiredChecks(required, checks)
    return { read: true, passed: passed.map(c => c.name), pending: pending.filter(name => !failed.some(c => c.name === name)), failures: await readCiFailures(this.#d.github, repository, failed.map(c => ({ name: c.name, url: c.url }))) }
  }

  async report(run: RunRow, report: DeliveryReviewReport): Promise<void> {
    const { outcome } = report
    if (!run.projectId) throw new Error('Task reviews require a project')
    // GitHub first, holding no lock. The verdict only moves the delivery on: the
    // merge pass reads the head again, under the lock, before anything merges.
    const [found] = await this.#d.db.select({ delivery: deliveries, project: projects }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId)).where(eq(deliveries.id, run.parentId!))
    if (!found || found.delivery.reviewState !== 'in_review' || found.delivery.prHeadSha !== run.headSha) throw new Error('The task changed during review; this verdict is stale')
    const pr = await this.#d.github.getPullRequest(found.project.repository, found.delivery.prNumber!)
    if (pr.state !== 'open' || pr.merged || pr.headSha !== run.headSha) throw new Error('The task\'s PR head changed; this verdict is stale')
    // Read merge base from GitHub outside the transaction so no DB row lock is held across RPCs
    const snapshot = report.outcome === 'approved'
      ? await approvalSnapshot(this.#d.github, found.project, run.headSha!)
      : { approvedHeadSha: null, approvedBaseSha: null }
    await this.#d.db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(eq(projects.id, run.projectId!))
      const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, run.parentId!)).for('update')
      const [current] = await tx.select().from(runs).where(eq(runs.id, run.id)).for('update')
      if (!project || !delivery || !current || !isActiveRun(current.state) || delivery.reviewState !== 'in_review' || delivery.prHeadSha !== run.headSha || !boardComplete(await deliveryBoard(tx, delivery.id))) throw new Error('The task changed during review; this verdict is stale')
      // Nothing else should hold the lock here, and a fix needs it
      if (report.outcome === 'changes_requested' && await activeOperation(tx, delivery.id)) throw new Error('The task changed during review; this verdict is stale')
      const actor: Actor = { kind: 'agent', role: 'reviewer', runId: run.id }
      const [previous] = await tx.select({ round: deliveryReviewRounds.round }).from(deliveryReviewRounds)
        .where(eq(deliveryReviewRounds.parentId, delivery.id)).orderBy(desc(deliveryReviewRounds.round)).limit(1)
      await tx.insert(deliveryReviewRounds).values({
        parentId: delivery.id, runId: run.id, reviewerId: run.agentId,
        round: (previous?.round ?? 0) + 1, headSha: run.headSha!,
        verdict: outcome, summary: report.summary, findings: report.findings, createdAt: this.#now()
      })
      await endRunIn(tx, run, { state: 'completed', outcome, summary: report.summary }, this.#now())
      await tx.update(deliveries).set({ reviewState: report.outcome === 'approved' ? 'human_review' : 'changes_requested', ...snapshot, updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
      await appendAudit(tx, { projectId: project.id, actor }, auditEvent('delivery.pr', { parentId: delivery.id, event: outcome, headSha: run.headSha, summary: report.summary }))
      if (report.outcome === 'changes_requested') await openDeliveryFix(tx, project, delivery, { fix: 'review', brief: report.findings.length ? `${report.summary}\n\n${findingsText(report.findings)}` : report.summary, headSha: run.headSha! }, actor, this.#now())
    })
    await publishDelivery(this.#d.db, this.#d.events, run.parentId!)
  }

  // D10's failed-run cap for integration reviews, whose runs have no task to
  // count on: this many failures in a row on one head stop the retries and
  // put the PR in front of the human. D27 has no failed state, so it's Human
  // review, where a refused merge also lands. Call before ending the run, in
  // its transaction: the delivery's lock comes first, as it does in `report`.
  async reviewFailed(tx: Executor, run: RunRow, error: string): Promise<boolean> {
    const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, run.parentId!)).for('update')
    if (delivery?.reviewState !== 'in_review' || delivery.prHeadSha !== run.headSha) return false
    const [project] = await tx.select({ failedRunCap: projects.failedRunCap }).from(projects).where(eq(projects.id, run.projectId!))
    const cap = project!.failedRunCap
    const recent = await tx.select({ state: runs.state }).from(runs)
      .where(and(eq(runs.parentId, delivery.id), eq(runs.role, 'reviewer'), eq(runs.headSha, delivery.prHeadSha!), ne(runs.id, run.id), inArray(runs.state, ['failed', 'completed'])))
      .orderBy(desc(runs.number)).limit(cap - 1)
    if (recent.length < cap - 1 || recent.some(r => r.state !== 'failed')) return false
    await tx.update(deliveries).set({ reviewState: 'human_review', updatedAt: this.#now() }).where(eq(deliveries.id, delivery.id))
    await appendAudit(tx, { projectId: run.projectId, actor: SERVER_ACTOR }, auditEvent('delivery.pr', { parentId: delivery.id, event: 'review_failed', headSha: delivery.prHeadSha, summary: `${REVIEW_FAILED} ${cap} times on this commit. The last run: ${error}` }))
    return true
  }
}
