import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DeliveryReviewItem, Inbox, RunJob } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

// Each test drives whole developer and reviewer rounds over a real WebSocket, so
// these need more time than the default on a busy machine
vi.setConfig({ testTimeout: 30_000 })

let t: TestApp
let runner: FakeRunner
beforeAll(async () => {
  t = await createTestApp('pglite', { listen: true })
  await t.db.update(schema.agents).set({ concurrency: 50, wakeIntervalSeconds: null })
  runner = await FakeRunner.connect(t.server!.url)
})
afterAll(async () => {
  runner?.close()
  await t?.close()
})

async function capture(name: string, data: unknown) {
  if (process.env.CORRAL_DELIVERY_EVIDENCE_DIR) await writeFile(join(process.env.CORRAL_DELIVERY_EVIDENCE_DIR, name), JSON.stringify(data, null, 2))
}

type Created = Awaited<ReturnType<TestApp['createTask']>>
const humanCheck = { text: 'Works on a real iPhone', checkedByHuman: true }
const row = async (id: string) => (await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0]!
const deliveryRow = async (id: string) => (await t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, id)))[0]!
const inbox = async () => (await t.request('GET', '/api/inbox')).json() as Promise<Inbox>

async function assigned(task: Created, role: RunJob['role']) {
  await t.orchestrator.scheduler.schedule()
  return (await runner.next('run.assign', m => 'taskId' in m.job && m.job.taskId === task.id && m.job.role === role)).job as RunJob & { branch: string }
}

async function createDelivery() {
  const project = await t.createProject()
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, createdBy: t.actor, title: 'Feature', reviewMode: 'parent' }).returning()
  return { project, delivery: delivery! }
}

async function ready(project: { slug: string }, task: Created) {
  expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })).status).toBe(200)
}

// Developer submits and the reviewer approves, judging only agent criteria
async function agentApprove(project: { slug: string, repository: string }, task: Created) {
  await ready(project, task)
  const dev = await assigned(task, 'developer')
  t.github.setBranch(project.repository, dev.branch, `head-${task.id}`)
  const agentCriteria = task.acceptanceCriteria.filter(c => !c.checkedByHuman)
  for (const c of agentCriteria) await runner.call(dev.runId, dev.leaseEpoch, 'attach_evidence', { criterionId: c.id, kind: 'note', note: 'Evidence' })
  expect(await runner.call(dev.runId, dev.leaseEpoch, 'report_outcome', { outcome: 'commit_submitted', note: 'Done', summary: 'The change', headSha: `head-${task.id}`, baseSha: 'delivery-tip' })).toMatchObject({ ok: true })
  const review = await assigned(task, 'reviewer')
  if (agentCriteria.length < task.acceptanceCriteria.length) expect(review.prompt).toContain('who confirms them at the task review')
  expect(await runner.call(review.runId, review.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'Checked', headSha: `head-${task.id}`, criteria: agentCriteria.map(c => ({ criterionId: c.id, met: true, note: 'Checked' })) })).toMatchObject({ ok: true })
}

// Puts an agent-approved task on the delivery branch, as the integrator would
async function integrate(task: Created) {
  const sha = `integrated-${task.id}`
  await t.db.update(schema.tasks).set({ status: 'merged', mergeCommitSha: sha, mergedAt: new Date() }).where(eq(schema.tasks.id, task.id))
  await t.db.update(schema.taskSubmissions).set({ integratedCommitSha: sha, integratedAt: new Date() }).where(eq(schema.taskSubmissions.taskId, task.id))
}

async function toHumanReview(project: { repository: string }, delivery: { id: string }) {
  const branch = (await deliveryRow(delivery.id)).branch!
  t.github.setBranch(project.repository, branch, `delivery-${delivery.id}-${Math.random()}`)
  await t.orchestrator.scheduler.schedule()
  const job = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.role === 'reviewer')).job
  expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'Integrates cleanly' })).toMatchObject({ ok: true })
  return (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
}

it('integrates sensitive and human-check work on agent approval, leaving both to the task approval', async () => {
  const { project, delivery } = await createDelivery()
  const flagged = await t.createTask(project.slug, { parentId: delivery.id, humanReview: true, acceptanceCriteria: ['Rotates the key'] })
  const checked = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false, acceptanceCriteria: ['API works', humanCheck] })
  await agentApprove(project, flagged)
  await agentApprove(project, checked)

  // Ready to merge goes straight to the integrator: no separate human approval
  expect(await row(flagged.id)).toMatchObject({ status: 'ready_to_merge', humanReview: true, integrationProtocol: 1 })
  expect(await row(checked.id)).toMatchObject({ status: 'ready_to_merge', humanReview: false, integrationProtocol: 1 })
  const open = await inbox()
  expect(open.needsYou.some(i => i.taskId === flagged.id || i.taskId === checked.id)).toBe(false)
  await capture('agent-approved-routing.json', { flagged: await row(flagged.id), humanCheck: await row(checked.id), inboxItemsForThem: open.needsYou.filter(i => i.taskId === flagged.id || i.taskId === checked.id) })

  const human = checked.acceptanceCriteria.find(c => c.checkedByHuman)!
  await integrate(flagged)
  await integrate(checked)
  const item = await toHumanReview(project, delivery)
  const [one, two] = item.tasks
  expect(one).toMatchObject({ humanReview: true, humanChecks: [] })
  expect(two).toMatchObject({ humanReview: false, humanChecks: [human.id] })
  // Commits are linked with no task PR
  expect(two!.task).toMatchObject({ pr: null, submission: { sequence: 1, submitted: { sha: `head-${checked.id}`, url: `https://github.com/${project.repository}/commit/head-${checked.id}` }, approved: { sha: `head-${checked.id}` }, integrated: { sha: `integrated-${checked.id}`, url: `https://github.com/${project.repository}/commit/integrated-${checked.id}` } } })
  expect(two!.task.submission!.integratedAt).toEqual(expect.any(String))
  const { branch } = await deliveryRow(delivery.id)
  const pr = [...t.github.pulls.values()].find(p => p.head === branch)!
  expect(pr.body).toContain(`/commit/integrated-${checked.id}`)
  expect(pr.body).toContain('Works on a real iPhone')
  // No evidence or verdict is invented for the human check
  expect(two!.evidence.filter(e => e.criterionId === human.id)).toEqual([])
  expect(two!.task.acceptanceCriteria.find(c => c.id === human.id)).toMatchObject({ met: null, checkedByHuman: true })
  expect(two!.task.latestReview!.criteria.find(c => c.criterionId === human.id)).toMatchObject({ met: null, note: 'Needs human check' })

  await capture('delivery-review-item.json', { request: { method: 'GET', url: '/api/inbox' }, response: item })
  await capture('delivery-pr-body.md.json', { body: pr.body })
  const approve = (body: object) => t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'approve', headSha: item.headSha, ...body })
  for (const partial of [{}, { confirmedCriteria: [human.id] }, { confirmedTasks: [flagged.id] }]) {
    const refused = await approve(partial)
    expect(refused.status).toBe(409)
    const failure = await refused.json()
    expect(failure).toMatchObject({ error: { constraint: 'human_checks_unconfirmed' } })
    await capture('approve-refused.json', { request: { method: 'POST', url: `/api/deliveries/${delivery.id}/review`, body: { action: 'approve', headSha: item.headSha, ...partial } }, status: 409, response: failure })
    expect((await deliveryRow(delivery.id)).reviewState).toBe('human_review')
  }
  // Approving confirms what the review showed (D28): a check reworded since is refused too
  const reworded = await approve({ confirmedCriteria: [human.id], confirmedTasks: [flagged.id], shownChecks: [{ id: human.id, text: 'Works on an iPhone' }] })
  expect(reworded.status).toBe(409)
  expect(await reworded.json()).toMatchObject({ error: { constraint: 'human_checks_unconfirmed' } })
  expect((await deliveryRow(delivery.id)).reviewState).toBe('human_review')
  const subtask = async () => (await t.request('GET', `/api/projects/${project.slug}/tasks/${checked.number}`).then(r => r.json()) as typeof checked).acceptanceCriteria.find(c => c.id === human.id)
  expect(await subtask()).toMatchObject({ met: null })
  expect((await approve({ confirmedCriteria: [human.id], confirmedTasks: [flagged.id], shownChecks: [{ id: human.id, text: human.text }] })).status).toBe(200)
  expect((await deliveryRow(delivery.id)).reviewState).toBe('ready_to_merge')
  // The subtask's check now reads as met, by a person
  expect(await subtask()).toMatchObject({ checkedByHuman: true, confirmedByHuman: true, met: true })
  await capture('approve-confirmed.json', { request: { method: 'POST', url: `/api/deliveries/${delivery.id}/review`, body: { action: 'approve', headSha: item.headSha, confirmedCriteria: [human.id], confirmedTasks: [flagged.id] } }, status: 200, delivery: await deliveryRow(delivery.id) })
  const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'delivery.pr'))
  expect(audit.map(a => a.detail)).toContainEqual(expect.objectContaining({ parentId: delivery.id, event: 'human_approved', confirmedCriteria: [human.id], confirmedChecks: [{ id: human.id, text: human.text }], confirmedTasks: [flagged.id] }))
})

it('sends a new human check on a Ready to merge PR-free task to the task, not to task review', async () => {
  const { project, delivery } = await createDelivery()
  const task = await t.createTask(project.slug, { parentId: delivery.id, acceptanceCriteria: ['API works'] })
  await agentApprove(project, task)
  const list = [...task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text })), humanCheck]
  expect((await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { acceptanceCriteria: list })).status).toBe(200)
  expect(await row(task.id)).toMatchObject({ status: 'ready_to_merge' })
})

it('keeps a prior approval for Backlog-only work, and invalidates it for board work and a new head', async () => {
  const { project, delivery } = await createDelivery()
  const task = await t.createTask(project.slug, { parentId: delivery.id, acceptanceCriteria: ['API works'] })
  await agentApprove(project, task)
  await integrate(task)
  const item = await toHumanReview(project, delivery)
  expect((await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'approve', headSha: item.headSha })).status).toBe(200)

  const later = await t.createTask(project.slug, { parentId: delivery.id, title: 'Someday' })
  expect(later.status).toBe('backlog')
  const held = (await deliveryRow(delivery.id)).reviewState
  expect(held).toBe('ready_to_merge')

  await ready(project, later)
  const invalidated = (await deliveryRow(delivery.id)).reviewState
  expect(invalidated).toBe('open')
  await capture('invalidation.json', { afterApproval: 'ready_to_merge', afterBacklogOnlyTask: held, afterTaskReachesBoard: invalidated })
  await t.db.update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, later.id))

  const again = await toHumanReview(project, delivery)
  expect((await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'approve', headSha: again.headSha })).status).toBe(200)
  const { branch } = await deliveryRow(delivery.id)
  t.github.setBranch(project.repository, branch!, 'someone-pushed')
  await t.orchestrator.mergePass()
  expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'in_review', prHeadSha: 'someone-pushed' })
  await capture('invalidation-new-head.json', { afterApproval: 'ready_to_merge', afterNewDeliveryHead: await deliveryRow(delivery.id) })
})

it('keeps task-level human review for standalone work, with its own PR', async () => {
  const project = await t.createProject()
  const standalone = await t.createTask(project.slug, { humanReview: true, acceptanceCriteria: ['Bug is fixed'] })
  for (const [p, task] of [[project, standalone]] as const) {
    await ready(p, task)
    const dev = await assigned(task, 'developer')
    t.github.setBranch(p.repository, dev.branch, `head-${task.id}`)
    for (const c of task.acceptanceCriteria) await runner.call(dev.runId, dev.leaseEpoch, 'attach_evidence', { criterionId: c.id, kind: 'note', note: 'Evidence' })
    expect(await runner.call(dev.runId, dev.leaseEpoch, 'report_outcome', { outcome: 'pr_opened', note: 'Done', summary: 'The change', headSha: `head-${task.id}` })).toMatchObject({ ok: true })
    const opened = await row(task.id)
    expect(opened).toMatchObject({ integrationProtocol: 0, prNumber: expect.any(Number) })
    const review = await assigned(task, 'reviewer')
    expect(await runner.call(review.runId, review.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'Checked', criteria: task.acceptanceCriteria.map(c => ({ criterionId: c.id, met: true, note: 'Checked' })) })).toMatchObject({ ok: true })
    expect(await row(task.id)).toMatchObject({ status: 'human_review' })
    const inboxItem = (await inbox()).needsYou.find(i => i.taskId === task.id)
    expect(inboxItem).toMatchObject({ type: 'human_review', prUrl: opened.prUrl })
    await capture('task-level-review-standalone.json', { request: { method: 'GET', url: '/api/inbox' }, task: await row(task.id), response: inboxItem })
    expect((await t.request('GET', `/api/projects/${p.slug}/tasks/${task.number}`).then(r => r.json()) as { submission: unknown }).submission).toBeNull()
  }
})
