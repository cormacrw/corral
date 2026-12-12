import { databaseFixture } from '@corral/db/testing'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DeliveryReviewItem, Inbox, RunJob } from '@corral/contracts'
import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { boardComplete } from '@corral/core'
import { deliveryEventText } from './deliveries.ts'
import { insertDeliveries } from './test-deliveries.ts'

let t: TestApp
let runner: FakeRunner
databaseFixture('postgres', async () => {
  t = await createTestApp('postgres', { listen: true })
  await t.db.update(schema.agents).set({ concurrency: 20, wakeIntervalSeconds: null })
  await t.db.update(schema.agents).set({ paused: true }).where(eq(schema.agents.role, 'developer'))
  runner = await FakeRunner.connect(t.server!.url)
})
afterAll(async () => {
  runner?.close()
  await t?.close()
})
// Every test works in its own project. Pausing them all here, even after a
// failure, keeps a test's leftovers out of the next test's scheduler passes.
afterEach(async () => {
  await t?.db.update(schema.projects).set({ paused: true })
})
const inbox = async () => (await fetch(`${t.server!.url}/api/inbox`)).json() as Promise<Inbox>
async function capture(name: string, data: unknown) {
  if (process.env.CORRAL_DELIVERY_EVIDENCE_DIR) await writeFile(join(process.env.CORRAL_DELIVERY_EVIDENCE_DIR, name), JSON.stringify(data, null, 2))
}
async function setup(mode: 'parent' | 'direct' = 'parent') {
  const project = await t.createProject({ defaultBranch: 'develop' })
  await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, createdBy: t.actor, title: `Saved searches · ${project.prefix}`, description: 'Search API and UI work together', reviewMode: mode, branch: `corral/delivery-${project.id}` }).returning()
  t.github.setBranch(project.repository, delivery!.branch!, `combined-${project.id}`)
  const task = await t.createTask(project.slug, { title: 'Search API', parentId: delivery!.id, acceptanceCriteria: ['Search API returns saved searches'] })
  const other = await t.createTask(project.slug, { title: 'Search UI', parentId: delivery!.id, acceptanceCriteria: ['UI displays saved searches from the API'] })
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, task.id))
  await t.db.update(schema.tasks).set({ status: 'ready', paused: true }).where(eq(schema.tasks.id, other.id))
  const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer'))
  const [run] = await t.db.insert(schema.runs).values({ agentId: agent!.id, projectId: project.id, taskId: task.id, role: 'developer', state: 'completed', endedAt: new Date() }).returning()
  await t.db.insert(schema.evidence).values({ runId: run!.id, taskId: task.id, criterionId: task.acceptanceCriteria[0]!.id, round: 0, size: 0, kind: 'note', note: 'Search API returns saved searches' })
  const [uiRun] = await t.db.insert(schema.runs).values({ agentId: agent!.id, projectId: project.id, taskId: other.id, role: 'developer', state: 'completed', endedAt: new Date() }).returning()
  await t.db.insert(schema.evidence).values({ runId: uiRun!.id, taskId: other.id, criterionId: other.acceptanceCriteria[0]!.id, round: 0, size: 0, kind: 'note', note: 'UI uses the same saved search response fields as the API' })
  await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
  return { project, delivery: delivery!, task, other }
}
async function lastMerge(otherId: string, parentId: string) {
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, otherId))
  await t.orchestrator.scheduler.schedule()
  return (await runner.next('run.assign', m => m.job.parentId === parentId)).job
}
async function report(job: RunJob, outcome: 'approved' | 'changes_requested') {
  return runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome, summary: outcome === 'approved' ? 'Checked API/UI contract and combined behavior; gates rerun without cache.' : 'UI sends the wrong search field; align it with the API.' })
}

it('opens the task\'s PR when its board contains a merged task and an Approved design', async () => {
  const { delivery, other } = await setup()
  await t.db.update(schema.tasks).set({ type: 'design', status: 'approved' }).where(eq(schema.tasks.id, other.id))
  await t.orchestrator.scheduler.schedule()
  const job = (await runner.next('run.assign', m => m.job.parentId === delivery.id)).job
  expect(job).toMatchObject({ role: 'reviewer', parentId: delivery.id })
  expect([...t.github.pulls.values()].some(p => p.head === delivery.branch)).toBe(true)
  expect(await t.request('GET', `/api/deliveries/${delivery.id}`).then(r => r.json())).toMatchObject({ taskCount: 2, mergedCount: 2 })
})

it('opens the task\'s PR only after the last board task merges; integration approval alone exposes all tasks and evidence', async () => {
  const { project, delivery, task, other } = await setup()
  await t.createTask(project.slug, { parentId: delivery.id, title: 'Future backlog work' })
  const removed = await t.createTask(project.slug, { parentId: delivery.id, title: 'Deleted work' })
  await t.db.update(schema.tasks).set({ deletedAt: new Date(), status: 'ready' }).where(eq(schema.tasks.id, removed.id))
  await t.orchestrator.scheduler.schedule()
  expect([...t.github.pulls.values()].some(p => p.head === delivery.branch)).toBe(false)
  const job = await lastMerge(other.id, delivery.id)
  const pr = [...t.github.pulls.values()].find(p => p.head === delivery.branch)!
  expect(pr.base).toBe('develop')
  expect(pr.body).toContain(task.ref)
  expect(pr.body).toContain(other.ref)
  expect(pr.body).toContain(`http://corral.test/tasks/${task.ref}`)
  expect(pr.body).not.toContain('Future backlog work')
  await capture('delivery-open.json', { scope: 'Isolated server with simulated GitHub, no remote PR created', board: [task.ref, other.ref], githubRequest: t.github.calls.find(c => c.method === 'openPullRequest' && c.args[0] === project.repository), githubResponse: pr, reviewerAssignment: job })
  expect(job).toMatchObject({ role: 'reviewer', taskId: null, branch: delivery.branch, headSha: pr.headSha, baseBranch: 'develop' })
  expect((await t.db.select().from(schema.runs).where(eq(schema.runs.id, job.runId)))[0]?.runnerName).toBeTruthy()
  expect(job.prompt).toContain('origin/develop')
  expect(job.prompt).toContain('Search API returns saved searches')
  expect(job.prompt).toContain(task.acceptanceCriteria[0]!.text)
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
  const context = await runner.call(job.runId, job.leaseEpoch, 'get_task', {})
  expect(context).toMatchObject({ ok: true, result: { parentId: delivery.id, tasks: expect.any(Array) } })
  const [proof] = await t.db.select({ id: schema.evidence.id }).from(schema.evidence).where(eq(schema.evidence.taskId, task.id))
  expect(await runner.call(job.runId, job.leaseEpoch, 'get_evidence', { evidenceId: proof!.id })).toMatchObject({ ok: true, result: { text: 'Search API returns saved searches' } })
  expect(await report(job, 'approved')).toMatchObject({ ok: true })
  const item = (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  expect(item.type).toBe('delivery_review')
  await capture('approved-inbox.json', { request: { method: 'GET', url: `${t.server!.url}/api/inbox` }, status: 200, response: await inbox(), project })
  expect(item.tasks.map(e => e.task.id)).toEqual([task.id, other.id])
  expect(item.tasks[0]!.evidence[0]!.note).toBe('Search API returns saved searches')
  // No duplicate PR or reviewer run while human review is pending.
  await t.orchestrator.scheduler.schedule()
  expect([...t.github.pulls.values()].filter(p => p.head === delivery.branch)).toHaveLength(1)
  expect((await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id)))).toHaveLength(1)
  const approved = await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'approve', headSha: item.headSha })
  expect(approved.status).toBe(200)
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
  expect(t.github.calls.some(c => c.method === 'merge')).toBe(false)
})

it('keeps changes requested out of Inbox and hands them to a developer run on the task, with no task', async () => {
  const { delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  const before = (await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id))).length
  expect(await report(job, 'changes_requested')).toMatchObject({ ok: true })
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
  expect(await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id))).toHaveLength(before)
  const [operation] = await t.db.select().from(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, delivery.id))
  expect(operation).toMatchObject({ kind: 'rebase', state: 'running', fix: 'review', expectedTargetSha: job.headSha })
  expect(operation!.fixBrief).toContain('wrong search field')
  await capture('changes-requested.json', { reviewerReport: { outcome: 'changes_requested', summary: 'UI sends the wrong search field; align it with the API.' }, request: { method: 'GET', url: `${t.server!.url}/api/inbox` }, status: 200, response: await inbox(), delivery: await (await fetch(`${t.server!.url}/api/deliveries/${delivery.id}`)).json() })
  expect(await reviewState(delivery.id)).toBe('changes_requested')
})

it('invalidates human and in-flight reviews when Backlog work reaches the board', async () => {
  const { project, delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  expect(await report(job, 'approved')).toMatchObject({ ok: true })
  const item = (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  const added = await t.createTask(project.slug, { parentId: delivery.id, title: 'New board requirement' })
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(true)
  expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${added.number}/transitions`, { type: 'approve' })).status).toBe(200)
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
  const [held] = await t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, delivery.id))
  expect(held!.reviewState).toBe('open')
  await capture('added-task.json', { before: item, addedTask: added, action: { method: 'POST', path: `/api/projects/${project.slug}/tasks/${added.number}/transitions`, body: { type: 'approve' }, status: 200 }, after: { request: { method: 'GET', url: `${t.server!.url}/api/inbox` }, status: 200, response: await inbox(), delivery: held } })
  expect((await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'approve', headSha: item.headSha })).status).toBe(409)
  const next = await lastMerge(added.id, delivery.id)
  const late = await t.createTask(project.slug, { parentId: delivery.id, title: 'Another requirement' })
  await t.request('POST', `/api/projects/${project.slug}/tasks/${late.number}/transitions`, { type: 'approve' })
  expect(await report(next, 'approved')).toMatchObject({ ok: false })
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
})

const reviewState = async (parentId: string) => (await t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, parentId)))[0]!.reviewState
const fixOf = async (parentId: string) => (await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, parentId))).find(t => t.kind === 'fix')!

it('human changes requested create a fix, hold the PR, and bring the same PR back after the fix merges', async () => {
  const { project, delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  expect(await report(job, 'approved')).toMatchObject({ ok: true })
  const pullsBefore = [...t.github.pulls.values()].filter(p => p.head === delivery.branch)
  const path = `/api/deliveries/${delivery.id}/review`
  expect((await t.request('POST', path, { action: 'approve', headSha: 'old-head' })).status).toBe(409)
  const feedback = 'A few problems:\n\n- Deleting a saved search does not ask for confirmation.\n- The empty state still says "No results"'
  const requested = await t.request('POST', path, { action: 'request_changes', headSha: job.headSha, text: feedback })
  expect(requested.status).toBe(200)
  const after = await inbox()
  expect(after.needsYou.some(i => i.id === delivery.id)).toBe(false)
  expect(after.resolved.some(i => 'parentId' in i && i.parentId === delivery.id && i.preview.includes('You requested changes'))).toBe(true)
  expect(await reviewState(delivery.id)).toBe('changes_requested')
  const fix = await fixOf(delivery.id)
  expect(fix).toMatchObject({ kind: 'fix', status: 'ready', parentId: delivery.id, title: expect.stringContaining('Deleting a saved search does not ask for confirmation') })
  expect(JSON.stringify(fix.description)).toContain('does not ask for confirmation')
  const criteria = await t.db.select().from(schema.acceptanceCriteria).where(eq(schema.acceptanceCriteria.taskId, fix.id)).orderBy(schema.acceptanceCriteria.position)
  expect(criteria.map(c => c.text)).toEqual(['Deleting a saved search does not ask for confirmation.', 'The empty state still says "No results"'])
  await capture('human-changes-requested.json', { request: { method: 'POST', path, body: { action: 'request_changes', headSha: job.headSha, text: feedback } }, status: requested.status, deliveryReviewState: await reviewState(delivery.id), fixTask: { ...fix, acceptanceCriteria: criteria.map(c => c.text) }, inboxNeedsYou: after.needsYou.filter(i => i.id === delivery.id), inboxResolved: after.resolved.filter(i => 'parentId' in i && i.parentId === delivery.id) })

  // Nothing can approve or merge the PR while the changes are outstanding,
  // and new board work doesn't clear the state.
  expect((await t.request('POST', path, { action: 'approve', headSha: job.headSha })).status).toBe(409)
  const added = await t.createTask(project.slug, { parentId: delivery.id, title: 'Late requirement' })
  await t.request('POST', `/api/projects/${project.slug}/tasks/${added.number}/transitions`, { type: 'approve' })
  await t.orchestrator.scheduler.schedule()
  expect(await reviewState(delivery.id)).toBe('changes_requested')
  expect(t.github.calls.some(c => c.method === 'merge')).toBe(false)
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, added.id))

  // The fix merges into the delivery branch: its head moves and review starts over.
  t.github.setBranch(project.repository, delivery.branch!, 'fixed-head')
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, fix.id))
  await t.orchestrator.scheduler.schedule()
  const second = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.runId !== job.runId)).job
  expect(second.headSha).toBe('fixed-head')
  expect(await reviewState(delivery.id)).toBe('in_review')
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
  expect(await report(second, 'approved')).toMatchObject({ ok: true })
  const back = (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  expect(back).toMatchObject({ type: 'delivery_review', headSha: 'fixed-head' })
  expect(back.tasks.map(e => e.task.id)).toContain(fix.id)
  const pullsAfter = [...t.github.pulls.values()].filter(p => p.head === delivery.branch)
  expect(pullsAfter.map(p => p.number)).toEqual(pullsBefore.map(p => p.number))
  await capture('fix-merged-inbox.json', { deliveryReviewState: await reviewState(delivery.id), prNumber: pullsAfter[0]!.number, secondReviewAssignment: { runId: second.runId, headSha: second.headSha, role: second.role }, inboxItem: { id: back.id, type: back.type, headSha: back.headSha, prUrl: back.prUrl, tasks: back.tasks.map(e => e.task.ref) } })
})

it('sends the task\'s PR back to review if its fix task is dropped from the board', async () => {
  const { delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  expect(await report(job, 'approved')).toMatchObject({ ok: true })
  expect((await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'request_changes', headSha: job.headSha, text: 'Deleting needs a confirmation' })).status).toBe(200)
  const fix = await fixOf(delivery.id)
  await t.db.update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, fix.id))
  await t.orchestrator.scheduler.schedule()
  const second = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.runId !== job.runId)).job
  expect(second.headSha).toBe(job.headSha)
  expect(await reviewState(delivery.id)).toBe('in_review')
})

it('never opens task PRs in direct mode', async () => {
  const { delivery, other } = await setup('direct')
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, other.id))
  await t.orchestrator.scheduler.schedule()
  expect([...t.github.pulls.values()].some(p => p.head === delivery.branch)).toBe(false)
})

it('fences a moved PR head and retries an expired integration lease', async () => {
  const { project, delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  t.github.setBranch(project.repository, delivery.branch!, 'new-combined-head')
  expect(await report(job, 'approved')).toMatchObject({ ok: false })
  expect((await inbox()).needsYou.some(i => i.id === delivery.id)).toBe(false)
  await t.mergePass()
  await t.orchestrator.scheduler.schedule()
  const next = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.runId !== job.runId)).job
  expect(next.headSha).toBe('new-combined-head')
  // Two simultaneous scheduling calls never duplicate the active review.
  await Promise.all([t.orchestrator.scheduler.schedule(), t.orchestrator.scheduler.schedule()])
  const live = await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))
  expect(live.filter(r => r.state === 'queued' || r.state === 'running')).toHaveLength(1)
  t.clock.now = new Date(t.clock.now.getTime() + 16 * 60 * 1000)
  await t.orchestrator.leases.sweepLeases()
  expect(await report(next, 'approved')).toMatchObject({ ok: false })
  await t.orchestrator.scheduler.schedule()
  const retried = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.runId !== next.runId && m.job.runId !== job.runId)).job
  expect(await report(retried, 'approved')).toMatchObject({ ok: true })
})

it('stops retrying after three failed reviews on a head and puts the task\'s PR in front of the human', async () => {
  const { delivery, other } = await setup()
  let job = await lastMerge(other.id, delivery.id)
  for (let attempt = 1; attempt < 3; attempt++) {
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    job = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.runId !== job.runId)).job
    expect(await reviewState(delivery.id)).toBe('in_review')
  }
  // An interrupted run says nothing about the review, so it doesn't count
  await t.db.update(schema.runs).set({ leaseExpiresAt: new Date(t.clock.now.getTime() - 1000) }).where(eq(schema.runs.id, job.runId))
  await t.orchestrator.leases.sweepLeases()
  await t.orchestrator.scheduler.schedule()
  job = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.runId !== job.runId)).job
  runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
  await vi.waitFor(async () => expect(await reviewState(delivery.id)).toBe('human_review'), { timeout: 20_000 })

  await t.orchestrator.scheduler.schedule()
  const runs = await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))
  expect(runs.filter(r => r.state === 'failed')).toHaveLength(3)
  expect(runs.filter(r => r.state === 'queued')).toHaveLength(0)
  const item = (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  expect(item.body).toContain('exited (code 1)')
  expect(item.sender.role).toBe('system')
})

it.each(['in_review', 'human_review'] as const)('sends a task with subtasks whose PR was closed in %s back to open, and reopening restarts review', async (state) => {
  const { delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  await t.db.update(schema.deliveries).set({ reviewState: state }).where(eq(schema.deliveries.id, delivery.id))
  const pr = [...t.github.pulls.values()].find(p => p.head === delivery.branch)!
  pr.state = 'closed'
  await t.mergePass()
  expect(await reviewState(delivery.id)).toBe('open')
  expect((await t.db.select().from(schema.runs).where(eq(schema.runs.id, job.runId)))[0]).toMatchObject({ state: 'interrupted', error: 'The task\'s PR closed' })
  await t.orchestrator.scheduler.schedule()
  expect(await reviewState(delivery.id)).toBe('open')

  pr.state = 'open'
  t.clock.now = new Date(t.clock.now.getTime() + 121_000)
  await t.orchestrator.scheduler.schedule()
  expect(await reviewState(delivery.id)).toBe('in_review')
})

it('holds no task lock while GitHub answers a verdict', async () => {
  const { delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  const live = t.github.getPullRequest.bind(t.github)
  const spy = vi.spyOn(t.github, 'getPullRequest').mockImplementationOnce(async (...args) => {
    // Would wait forever if the verdict held the row
    await t.db.update(schema.deliveries).set({ updatedAt: new Date() }).where(eq(schema.deliveries.id, delivery.id))
    return live(...args)
  })
  expect(await report(job, 'approved')).toMatchObject({ ok: true })
  spy.mockRestore()
})

it('starts no integration review until a reviewer runner has a free slot, then records the runner on the run', async () => {
  const { delivery, other } = await setup()
  await t.db.update(schema.agents).set({ paused: true }).where(eq(schema.agents.role, 'reviewer'))
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, other.id))
  await t.orchestrator.scheduler.schedule()
  await t.db.update(schema.agents).set({ paused: false }).where(eq(schema.agents.role, 'reviewer'))
  const [reviewer] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'reviewer'))
  expect(await t.orchestrator.deliveryReviews.claim(reviewer!.id, async () => null)).toBeNull()
  expect(await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))).toEqual([])
  await t.orchestrator.scheduler.schedule()
  const { job } = await runner.next('run.assign', m => m.job.parentId === delivery.id)
  const [run] = await t.db.select().from(schema.runs).where(eq(schema.runs.id, job.runId))
  expect(run!.runnerId).toBe('r1')
})

it('completes task boards with Approved designs and Merged implementation tasks', () => {
  expect(boardComplete([])).toBe(false)
  expect(boardComplete([{ type: 'design', status: 'approved' }, { type: 'task', status: 'merged' }])).toBe(true)
  expect(boardComplete([{ type: 'design', status: 'merged' }])).toBe(false)
  expect(boardComplete([{ type: 'task', status: 'approved' }])).toBe(false)
})

it('keeps reading history from before task fixes ran with no task (D29)', () => {
  const text = (detail: object) => deliveryEventText(detail as Parameters<typeof deliveryEventText>[0])
  // Legacy events still read as words, not their raw event names
  expect(text({ event: 'rebase_handed_off' })).not.toContain('rebase_handed_off')
  expect(text({ event: 'conflict', summary: 'a.ts' })).toMatch(/^(?!conflict).+: a\.ts$/)
  // A stopped fix reads differently from a stopped rebase
  expect(text({ event: 'sync_failed' })).not.toContain('sync_failed')
  expect(text({ event: 'sync_failed', fix: 'ci' })).not.toBe(text({ event: 'sync_failed' }))
})

it('keeps structured findings and separate rounds at their reviewed heads, including an empty report', async () => {
  const { project, delivery, task, other } = await setup()
  const first = await lastMerge(other.id, delivery.id)
  const findings = [
    { level: 'blocking', text: 'UI sends query but the API expects search.', taskRefs: [task.ref, other.ref] },
    { level: 'non_blocking', text: 'Use the same example in both docs.', taskRefs: [other.ref] }
  ]
  const input = { outcome: 'changes_requested', summary: 'Align the API and UI search fields.', findings }
  const response = await runner.call(first.runId, first.leaseEpoch, 'report_outcome', input)
  expect(response).toMatchObject({ ok: true })
  const [stored] = await t.db.select().from(schema.deliveryReviewRounds).where(eq(schema.deliveryReviewRounds.parentId, delivery.id))
  expect(stored).toMatchObject({ round: 1, verdict: 'changes_requested', headSha: first.headSha, runId: first.runId, findings })
  // The developer fixing it gets the findings, not only the summary
  const [operation] = await t.db.select().from(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, delivery.id))
  expect(operation!.fixBrief).toContain('UI sends query but the API expects search.')
  // A duplicate report cannot append a second round.
  expect(await runner.call(first.runId, first.leaseEpoch, 'report_outcome', input)).toMatchObject({ ok: false })
  // The report poked a scheduling pass. Let it finish first: a pass that
  // read the PR before the push below would start review on the old head.
  await t.orchestrator.scheduler.schedule()
  // The fix's own path is covered in delivery-sync.test.ts; here it only moves the head
  await t.db.update(schema.taskIntegrationOperations).set({ state: 'failed' }).where(eq(schema.taskIntegrationOperations.parentId, delivery.id))
  await t.db.update(schema.runs).set({ state: 'failed', endedAt: new Date() }).where(and(eq(schema.runs.parentId, delivery.id), eq(schema.runs.role, 'developer')))
  // Push the head the way the runner does, so the branch and the PR agree
  t.github.setBranch(project.repository, delivery.branch!, 'fixed-integration-head')
  await t.db.update(schema.deliveries).set({ reviewState: 'open', prHeadSha: 'fixed-integration-head' }).where(eq(schema.deliveries.id, delivery.id))
  await t.mergePass()
  await t.orchestrator.scheduler.schedule()
  const second = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.role === 'reviewer' && m.job.runId !== first.runId)).job
  expect(second.headSha).toBe('fixed-integration-head')
  expect(second.prompt).toContain('UI sends query but the API expects search.')
  const emptyInput = { outcome: 'approved', summary: 'The search fields now agree.' }
  const emptyResponse = await runner.call(second.runId, second.leaseEpoch, 'report_outcome', emptyInput)
  expect(emptyResponse).toMatchObject({ ok: true })
  const result = await inbox()
  const item = result.needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  expect(item.reviewRounds).toEqual([
    { round: 1, verdict: 'changes_requested', reviewer: { id: stored!.reviewerId, name: expect.any(String) }, headSha: first.headSha, summary: input.summary, findings, at: expect.any(String) },
    { round: 2, verdict: 'approved', reviewer: { id: expect.any(String), name: expect.any(String) }, headSha: second.headSha, summary: emptyInput.summary, findings: [], at: expect.any(String) }
  ])
  expect(item.findings).toEqual([])
  await capture('structured-rounds.json', {
    scope: 'Isolated HTTP server and runner WebSocket with simulated GitHub; no remote writes',
    reports: [{ runId: first.runId, input, response }, { runId: second.runId, input: emptyInput, response: emptyResponse }],
    inbox: { request: { method: 'GET', url: `${t.server!.url}/api/inbox` }, status: 200, response: item }
  })
})

it('keeps a pre-round integration review in Inbox with its summary and empty findings', async () => {
  const { delivery, other } = await setup()
  const job = await lastMerge(other.id, delivery.id)
  // Historical persisted shape: completed run and delivery state, no round row.
  const summary = 'Legacy review: API and UI integrate correctly.'
  await t.db.update(schema.runs).set({ state: 'completed', outcome: 'approved', summary, endedAt: new Date() }).where(eq(schema.runs.id, job.runId))
  await t.db.update(schema.deliveries).set({ reviewState: 'human_review' }).where(eq(schema.deliveries.id, delivery.id))
  const item = (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  expect(item).toMatchObject({ type: 'delivery_review', body: summary, findings: [], reviewRounds: [] })
  await capture('legacy-review.json', {
    scope: 'Pre-change database shape: approved run with summary and no delivery_review_rounds row',
    request: { method: 'GET', url: `${t.server!.url}/api/inbox` }, status: 200, response: item
  })
})
