import { schema } from '@corral/db'
import { eq, isNotNull } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createFixTask, transitionTask } from './tasks.ts'
import type { InvalidatedDeliveries } from './delivery-review-state.ts'
import { publishInvalidatedDeliveries } from './deliveries.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { insertDeliveries } from './test-deliveries.ts'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp('pglite')
})
afterEach(async () => t?.close())

async function setup() {
  const project = await t.createProject()
  await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  const deliveries = await insertDeliveries(t.db,
    ['human_review', 'ready_to_merge'].map((reviewState, i) => ({
      projectId: project.id, title: `Review ${i}`, createdBy: t.actor,
      reviewState: reviewState as 'human_review' | 'ready_to_merge',
      branch: `delivery-${i}`, prNumber: i + 1
    }))
  ).returning()
  return { project, first: deliveries[0]!, second: deliveries[1]! }
}

it('publishes the committed delivery review reset when Backlog work becomes Ready', async () => {
  const { project, first } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  expect(t.events.filter(e => e.type === 'delivery.updated')).toEqual([])
  const committed: Promise<string | null>[] = []
  const unsubscribe = t.bus.subscribe((event) => {
    if (event.type === 'delivery.updated') {
      committed.push(t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, event.delivery.id))
        .then(rows => rows[0]!.reviewState))
    }
  })
  const response = await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })
  unsubscribe()
  expect(response.status).toBe(200)
  expect(t.events.filter(e => e.type === 'delivery.updated')).toMatchObject([
    { delivery: { id: first.id, reviewState: 'open', taskCount: 1 } }
  ])
  expect(await Promise.all(committed)).toEqual(['open'])
})

it('publishes both delivery resets when a board task moves between deliveries', async () => {
  const { project, first, second } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  await t.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, task.id))
  const response = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { parentId: second.id })
  expect(response.status).toBe(200)
  expect(t.events.filter(e => e.type === 'delivery.updated')).toMatchObject([
    { delivery: { id: first.id, reviewState: 'open', taskCount: 0 } },
    { delivery: { id: second.id, reviewState: 'open', taskCount: 1 } }
  ])
})

it('publishes no reset when the task edit rolls back', async () => {
  const { project, first, second } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  await t.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, task.id))
  const response = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { parentId: second.id, dependsOn: [999] })
  expect(response.status).toBe(400)
  expect(t.events.filter(e => e.type === 'delivery.updated')).toEqual([])
  const rows = await t.db.select().from(schema.deliveries).where(isNotNull(schema.deliveries.reviewMode))
  expect(rows.map(e => e.reviewState).sort()).toEqual(['human_review', 'ready_to_merge'])
})

it('collects and publishes a reset for a task created directly on the board', async () => {
  const { project, first } = await setup()
  const [row] = await t.db.select().from(schema.projects).where(eq(schema.projects.id, project.id))
  const invalidatedDeliveries: InvalidatedDeliveries = new Map()
  await createFixTask(t.db, row!, first.id, 'New board work', t.actor, { invalidatedDeliveries })
  expect(t.events.filter(e => e.type === 'delivery.updated')).toEqual([])
  await publishInvalidatedDeliveries(t.db, t.bus, invalidatedDeliveries)
  expect(t.events.filter(e => e.type === 'delivery.updated')).toMatchObject([
    { delivery: { id: first.id, reviewState: 'open', taskCount: 1 } }
  ])
})

async function activeReview(parentId: string, projectId: string) {
  const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'reviewer'))
  const [run] = await t.db.insert(schema.runs).values({ agentId: agent!.id, projectId, parentId, role: 'reviewer', state: 'running' }).returning()
  return run!
}

const interrupted = () => t.events.flatMap(e => e.type === 'run.updated' ? [{ id: e.run.id, state: e.run.state }] : [])

it('publishes the interrupted review run once the task move has committed, with no runner acknowledgement', async () => {
  const { project, first } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  const run = await activeReview(first.id, project.id)
  const committed: Promise<string>[] = []
  const unsubscribe = t.bus.subscribe((event) => {
    if (event.type === 'run.updated') {
      committed.push(t.db.select().from(schema.runs).where(eq(schema.runs.id, event.run.id)).then(rows => rows[0]!.state))
    }
  })
  const response = await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })
  unsubscribe()
  expect(response.status).toBe(200)
  expect(interrupted()).toEqual([{ id: run.id, state: 'interrupted' }])
  expect(await Promise.all(committed)).toEqual(['interrupted'])
})

it('publishes interrupted runs from both deliveries when a board task moves between them', async () => {
  const { project, first, second } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  await t.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, task.id))
  const runs = [await activeReview(first.id, project.id), await activeReview(second.id, project.id)]
  const response = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { parentId: second.id })
  expect(response.status).toBe(200)
  expect(interrupted()).toEqual(runs.map(run => ({ id: run.id, state: 'interrupted' })))
})

it('keeps every interrupted run when one transaction invalidates a delivery twice', async () => {
  const { project, first } = await setup()
  const tasks = [await t.createTask(project.slug, { parentId: first.id }), await t.createTask(project.slug, { parentId: first.id })]
  const run = await activeReview(first.id, project.id)
  const invalidatedDeliveries: InvalidatedDeliveries = new Map()
  await t.db.transaction(async (tx) => {
    for (const task of tasks) await transitionTask(tx, task.id, { type: 'approve' }, t.actor, { invalidatedDeliveries })
  })
  expect(t.events.filter(e => e.type === 'run.updated')).toEqual([])
  await publishInvalidatedDeliveries(t.db, t.bus, invalidatedDeliveries)
  expect(interrupted()).toEqual([{ id: run.id, state: 'interrupted' }])
})

it('leaves the review run active and unpublished when the task edit rolls back', async () => {
  const { project, first, second } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  await t.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, task.id))
  const run = await activeReview(first.id, project.id)
  const response = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { parentId: second.id, dependsOn: [999] })
  expect(response.status).toBe(400)
  expect(interrupted()).toEqual([])
  const [row] = await t.db.select().from(schema.runs).where(eq(schema.runs.id, run.id))
  expect(row!.state).toBe('running')
})

it('publishes the interrupted review run after Plan approval commits', async () => {
  const { project, first } = await setup()
  const task = await t.createTask(project.slug, { parentId: first.id })
  const run = await activeReview(first.id, project.id)
  const [session] = await t.db.insert(schema.conversations).values({ projectId: project.id, title: 'More work', createdBy: t.actor }).returning()
  const [plan] = await t.db.insert(schema.plans).values({ sessionId: session!.id, projectId: project.id, parentId: first.id, version: 1, title: 'More work' }).returning()
  await t.db.insert(schema.planDeliveries).values({ planId: plan!.id, parentId: first.id, key: 'e1', position: 0 })
  await t.db.insert(schema.planTasks).values({ planId: plan!.id, taskId: task.id, key: 't1', change: 'added', position: 0 })
  const response = await t.request('POST', `/api/reins/plans/${plan!.id}/approve`, { to: 'ready' })
  expect(response.status).toBe(200)
  expect(interrupted()).toEqual([{ id: run.id, state: 'interrupted' }])
})

it('retries the rebase of a stopped delivery without touching its review', async () => {
  const { project, first } = await setup()
  await t.db.update(schema.deliveries).set({ reviewState: 'ready_to_merge', syncError: 'Rebasing failed 3 times', prHeadSha: 'abc123' }).where(eq(schema.deliveries.id, first.id))
  const run = await activeReview(first.id, project.id)
  const response = await t.request('POST', `/api/deliveries/${first.id}/review`, { action: 'rebase', headSha: 'abc123' })
  expect(response.status).toBe(200)
  expect(t.events.filter(e => e.type === 'delivery.updated')).toMatchObject([{ delivery: { id: first.id, reviewState: 'ready_to_merge' } }])
  const [row] = await t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, first.id))
  expect(row).toMatchObject({ reviewState: 'ready_to_merge', syncError: null, syncRetriedAt: expect.any(Date) })
  expect(interrupted()).toEqual([])
  expect((await t.db.select().from(schema.runs).where(eq(schema.runs.id, run.id)))[0]!.state).toBe('running')
})
