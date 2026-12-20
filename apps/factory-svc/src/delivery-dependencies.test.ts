import type { Task } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { claimNextTask } from './claim.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { boardComplete } from '@corral/core'
import { deliveryBoard } from './parents.ts'
import { insertDeliveries } from './test-deliveries.ts'

const { agents, deliveries, deliveryDependencies, tasks } = schema

describe('delivery scheduling', () => {
  let t: TestApp
  let runner: FakeRunner | undefined
  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
  })
  afterEach(async () => {
    runner?.close()
    runner = undefined
    await t.orchestrator.scheduler.schedule()
    await t.db.delete(schema.projects)
  })
  afterAll(async () => {
    await t?.close()
  })

  async function setup() {
    const project = await t.createProject({ repository: 'cormacrw/test-app', defaultBranch: 'main' })
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const [a, b] = await insertDeliveries(t.db, ['Foundation', 'Application'].map(title => ({ projectId: project.id, title, createdBy: t.actor }))).returning()
    await t.db.insert(deliveryDependencies).values({ projectId: project.id, parentId: b!.id, dependsOnParentId: a!.id })
    const first = await t.createTask(project.slug)
    const second = await t.createTask(project.slug)
    await t.db.update(tasks).set({ parentId: a!.id, status: 'blocked', statusReason: 'Waiting for a decision' }).where(eq(tasks.id, first.id))
    await t.db.update(tasks).set({ parentId: b!.id, status: 'ready' }).where(eq(tasks.id, second.id))
    const [dev] = await t.db.select().from(agents).where(eq(agents.role, 'developer'))
    await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
    return { project, a: a!, b: b!, first, second, dev: dev! }
  }

  it('counts Approved designs and Merged tasks as done in both delivery API views', async () => {
    const { project, a, first, second } = await setup()
    await t.db.update(tasks).set({ type: 'design', status: 'approved', statusReason: null }).where(eq(tasks.id, first.id))
    await t.db.update(tasks).set({ parentId: a.id, status: 'merged' }).where(eq(tasks.id, second.id))
    expect(await t.request('GET', `/api/deliveries/${a.id}`).then(r => r.json())).toMatchObject({ taskCount: 2, mergedCount: 2 })
    const list = await t.request('GET', `/api/projects/${project.slug}/deliveries`).then(r => r.json()) as { id: string, taskCount: number, mergedCount: number }[]
    expect(list.find(e => e.id === a.id)).toMatchObject({ taskCount: 2, mergedCount: 2 })
    // A legacy Merged design is unfinished until repaired by a reviewed migration.
    await t.db.update(tasks).set({ status: 'merged' }).where(eq(tasks.id, first.id))
    expect(await t.request('GET', `/api/deliveries/${a.id}`).then(r => r.json())).toMatchObject({ taskCount: 2, mergedCount: 1 })
  })

  it('reports unfinished prerequisite deliveries on API tasks and clears them in live completion updates', async () => {
    const { project, a, first, second } = await setup()
    const get = async (number: number) => (await t.request('GET', `/api/projects/${project.slug}/tasks/${number}`)).json()
    expect(await get(second.number)).toMatchObject({ dependsOn: [], waitingOnDeliveries: [{ id: a.id, title: a.title }] })
    expect(await get(first.number)).toMatchObject({ waitingOnDeliveries: [] })
    for (const status of ['draft', 'backlog', 'merged'] as const) {
      await t.db.update(tasks).set({ status, statusReason: null }).where(eq(tasks.id, first.id))
      expect(await get(second.number)).toMatchObject({ waitingOnDeliveries: [] })
    }
    await t.db.update(tasks).set({ status: 'blocked', statusReason: 'Waiting for a decision', deletedAt: new Date() }).where(eq(tasks.id, first.id))
    expect(await get(second.number)).toMatchObject({ waitingOnDeliveries: [] })
    await t.db.update(tasks).set({ status: 'human_review', statusReason: null, type: 'spike', humanReview: true, deletedAt: null }).where(eq(tasks.id, first.id))
    expect(await get(second.number)).toMatchObject({ waitingOnDeliveries: [{ id: a.id, title: a.title }] })
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${first.number}/approve`)).status).toBe(200)
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ id: second.id, waitingOnDeliveries: [] }) }))
  })

  it('finishes a delivery containing an Approved design and releases its dependent delivery', async () => {
    const { project, a, first, second } = await setup()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    await t.db.update(tasks).set({ type: 'design', status: 'human_review', statusReason: null }).where(eq(tasks.id, first.id))
    const blob = await t.blobs.put(Buffer.from('design'))
    await t.db.insert(schema.designVersions).values({ taskId: first.id, version: 1, bundleBlob: blob, specBlob: blob, branch: `design/${first.ref}`, commitSha: 'design-head' })
    runner = await FakeRunner.connect(t.server!.url)
    expect(await t.request('GET', `/api/tasks/${second.ref}`).then(r => r.json())).toMatchObject({ waitingOnDeliveries: [{ id: a.id }] })
    expect(boardComplete(await deliveryBoard(t.db, a.id))).toBe(false)
    expect((await t.request('POST', `/api/inbox/${first.id}/actions`, { action: 'approve' })).status).toBe(200)
    expect(boardComplete(await deliveryBoard(t.db, a.id))).toBe(true)
    expect(await t.request('GET', `/api/tasks/${second.ref}`).then(r => r.json())).toMatchObject({ waitingOnDeliveries: [] })
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ id: second.id, waitingOnDeliveries: [] }) }))
    expect(await t.request('GET', `/api/deliveries/${a.id}`).then(r => r.json())).toMatchObject({ taskCount: 1, mergedCount: 1 })
  })

  it('names the delivery that holds a task behind a Merged dependency, under the claim\'s rule', async () => {
    const { project, a, first, second, dev } = await setup()
    await t.db.delete(deliveryDependencies)
    await t.db.update(deliveries).set({ reviewMode: 'parent', branch: 'corral/delivery-foundation', prNumber: 12, reviewState: 'open' }).where(eq(deliveries.id, a.id))
    await t.db.update(tasks).set({ status: 'merged', statusReason: null }).where(eq(tasks.id, first.id))
    await t.db.insert(schema.taskDependencies).values({ projectId: project.id, taskId: second.id, dependsOnId: first.id })
    const get = async () => (await (await t.request('GET', `/api/projects/${project.slug}/tasks/${second.number}`)).json()) as Task
    const held = { id: a.id, title: a.title }

    expect(await get()).toMatchObject({ status: 'ready', dependsOn: [first.ref], waitingOnDeliveries: [held] })
    expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).toBeNull()
    const [listed] = (await (await t.request('GET', `/api/projects/${project.slug}/tasks?view=all`)).json() as Task[]).filter(task => task.id === second.id)
    expect(listed!.waitingOnDeliveries).toEqual([held])

    // A delivery dependency on the same delivery names it once
    await t.db.insert(deliveryDependencies).values({ projectId: project.id, parentId: second.parentId ?? (await get()).parentId!, dependsOnParentId: a.id })
    expect((await get()).waitingOnDeliveries).toEqual([held])
    await t.db.delete(deliveryDependencies)

    // The dependency's own status is the reason until it merges
    await t.db.update(tasks).set({ status: 'agent_review', statusReason: null }).where(eq(tasks.id, first.id))
    expect((await get()).waitingOnDeliveries).toEqual([])
    await t.db.update(tasks).set({ status: 'merged', statusReason: null }).where(eq(tasks.id, first.id))

    // The same exceptions as the claim: a spike and a task in the same delivery don't wait
    await t.db.update(tasks).set({ type: 'spike' }).where(eq(tasks.id, first.id))
    expect((await get()).waitingOnDeliveries).toEqual([])
    await t.db.update(tasks).set({ type: 'task' }).where(eq(tasks.id, first.id))
    await t.db.update(tasks).set({ parentId: a.id }).where(eq(tasks.id, second.id))
    expect((await get()).waitingOnDeliveries).toEqual([])
    await t.db.update(tasks).set({ parentId: null }).where(eq(tasks.id, second.id))
    expect((await get()).waitingOnDeliveries).toEqual([held])

    await t.db.update(deliveries).set({ reviewState: 'merged' }).where(eq(deliveries.id, a.id))
    expect(await get()).toMatchObject({ status: 'ready', waitingOnDeliveries: [] })
    expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).not.toBeNull()
  })

  it('changes the review mode until a task has opened a PR, and says so on the delivery', async () => {
    const { a, first } = await setup()
    await t.db.update(deliveries).set({ reviewMode: 'parent' }).where(eq(deliveries.id, a.id))
    const patch = (input: object) => t.request('PATCH', `/api/deliveries/${a.id}`, input)
    // each_task is retired: nothing accepts it
    expect((await patch({ reviewMode: 'each_task' })).status).toBe(400)
    const saved = await patch({ reviewMode: 'direct' })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ reviewMode: 'direct', reviewModeLocked: false })
    expect(await (await t.request('GET', `/api/deliveries/${a.id}`)).json()).toMatchObject({ reviewMode: 'direct', reviewModeLocked: false })

    await t.db.update(tasks).set({ prNumber: 7, prUrl: 'https://github.com/cormacrw/test-app/pull/7', deletedAt: new Date() }).where(eq(tasks.id, first.id))
    expect(await (await t.request('GET', `/api/deliveries/${a.id}`)).json()).toMatchObject({ reviewModeLocked: true })
    const rejected = await patch({ reviewMode: 'parent' })
    expect(rejected.status).toBe(409)
    expect(await rejected.json()).toMatchObject({ error: { code: 'invalid_input' } })
    expect((await patch({ reviewMode: 'direct', title: 'Renamed' })).status).toBe(200)
    expect(await (await t.request('GET', `/api/deliveries/${a.id}`)).json()).toMatchObject({ reviewMode: 'direct', title: 'Renamed' })
  })

  it('links the delivery PR from the delivery', async () => {
    const { project, a } = await setup()
    await t.db.update(deliveries).set({ reviewMode: 'parent', prNumber: 12 }).where(eq(deliveries.id, a.id))
    const list = await (await t.request('GET', `/api/projects/${project.slug}/deliveries`)).json()
    expect(list).toContainEqual(expect.objectContaining({ id: a.id, prUrl: 'https://github.com/cormacrw/test-app/pull/12', reviewModeLocked: true }))
  })

  it('claims task and delivery dependents of Approved designs, but never treats normal Approved or design Merged as done', async () => {
    const { project, a, first, second, dev } = await setup()
    await t.db.insert(schema.taskDependencies).values({ projectId: project.id, taskId: second.id, dependsOnId: first.id })
    const normal = await t.createTask(project.slug, { description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Normal work in the prerequisite delivery' }] }] } })
    await t.db.update(tasks).set({ parentId: a.id, status: 'merged' }).where(eq(tasks.id, normal.id))
    const get = async () => (await t.request('GET', `/api/projects/${project.slug}/tasks/${second.number}`)).json()
    for (const [type, status] of [['design', 'human_review'], ['design', 'merged'], ['task', 'approved'], ['task', 'ready_to_merge']] as const) {
      await t.db.update(tasks).set({ type, status, statusReason: null }).where(eq(tasks.id, first.id))
      expect(await get()).toMatchObject({ waitingOnDeliveries: [{ id: a.id }] })
      expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).toBeNull()
    }
    await t.db.update(tasks).set({ type: 'design', status: 'approved', statusReason: null }).where(eq(tasks.id, first.id))
    expect(await get()).toMatchObject({ waitingOnDeliveries: [] })
    expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).toMatchObject({ taskId: second.id, status: 'in_progress' })
  })

  it('edits dependencies through the API, audits and rejects cycles and task deadlocks atomically', async () => {
    const { project, a, b, first, second, dev } = await setup()
    const put = (id: string, dependsOn: string[]) => t.request('PUT', `/api/deliveries/${id}/dependencies`, { dependsOn })
    expect((await put(b.id, [])).status).toBe(200)
    const claim = await claimNextTask(t.db, dev.id, new Date(), [second.id])
    expect(claim?.taskId).toBe(second.id)
    await t.db.update(schema.runs).set({ state: 'completed', endedAt: new Date() }).where(eq(schema.runs.id, claim!.runId))
    await t.db.update(tasks).set({ status: 'ready', leaseRunId: null, leaseRole: null, leaseExpiresAt: null }).where(eq(tasks.id, second.id))
    expect((await put(b.id, [a.id])).status).toBe(200)
    expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).toBeNull()
    const cycle = await put(a.id, [b.id])
    expect(cycle.status).toBe(400)
    expect(JSON.stringify(await cycle.json())).toMatch(/Foundation → Application → Foundation|Application → Foundation → Application/)
    expect((await t.request('GET', `/api/deliveries/${a.id}`)).status).toBe(200)
    expect(await (await t.request('GET', `/api/deliveries/${a.id}`)).json()).toMatchObject({ dependsOn: [], blocks: [b.id] })
    await put(b.id, [])
    await t.db.insert(schema.taskDependencies).values({ projectId: project.id, taskId: first.id, dependsOnId: second.id })
    const deadlock = await put(b.id, [a.id])
    expect(deadlock.status).toBe(400)
    const message = JSON.stringify(await deadlock.json())
    expect(message).toContain('Foundation')
    expect(message).toContain('Application')
    expect(await (await t.request('GET', `/api/deliveries/${b.id}`)).json()).toMatchObject({ dependsOn: [] })
    const other = await t.createProject()
    const [foreign] = await insertDeliveries(t.db, { projectId: other.id, title: 'Foreign', createdBy: t.actor }).returning()
    expect((await put(b.id, [foreign!.id])).status).toBe(400)
    expect((await put(b.id, [b.id])).status).toBe(400)
    const audits = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.projectId, project.id))
    expect(audits.filter(a => a.action === 'delivery.updated')).toHaveLength(3)
  })

  it('blocks for every unfinished board state and permits Merged, Draft, Backlog, deleted and empty deliveries', async () => {
    const { first, second, dev } = await setup()
    for (const status of ['ready', 'in_progress', 'agent_review', 'human_review', 'ready_to_merge', 'blocked', 'failed'] as const) {
      await t.db.update(tasks).set({ status, statusReason: status === 'blocked' || status === 'failed' ? 'Waiting for a decision' : null }).where(eq(tasks.id, first.id))
      expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).toBeNull()
    }
    for (const status of ['draft', 'backlog', 'merged'] as const) {
      await t.db.update(tasks).set({ status, statusReason: null }).where(eq(tasks.id, first.id))
      const claim = await claimNextTask(t.db, dev.id, new Date(), [second.id])
      expect(claim?.taskId).toBe(second.id)
      await t.db.update(schema.runs).set({ state: 'completed', endedAt: new Date() }).where(eq(schema.runs.id, claim!.runId))
      await t.db.update(tasks).set({ status: 'ready', leaseRunId: null, leaseRole: null, leaseExpiresAt: null }).where(eq(tasks.id, second.id))
    }
    await t.db.update(tasks).set({ status: 'blocked', statusReason: 'Waiting for a decision', deletedAt: new Date() }).where(eq(tasks.id, first.id))
    expect((await claimNextTask(t.db, dev.id, new Date(), [second.id]))?.taskId).toBe(second.id)
  })

  it('keeps explicit task dependencies and leaves tasks without deliveries unaffected', async () => {
    const { project, first, second, dev, a } = await setup()
    const outside = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, outside.id))
    expect((await claimNextTask(t.db, dev.id, new Date(), [outside.id]))?.taskId).toBe(outside.id)
    await t.db.update(agents).set({ concurrency: 10 }).where(eq(agents.id, dev.id))
    await t.db.update(tasks).set({ status: 'merged', statusReason: null }).where(eq(tasks.id, first.id))
    await t.db.insert(schema.taskDependencies).values({ projectId: project.id, taskId: second.id, dependsOnId: outside.id })
    expect(await claimNextTask(t.db, dev.id, new Date(), [second.id])).toBeNull()
    await t.db.delete(schema.taskDependencies).where(eq(schema.taskDependencies.taskId, second.id))
    // Removing all tasks from A makes it done too.
    await t.db.delete(tasks).where(eq(tasks.id, first.id))
    expect((await claimNextTask(t.db, dev.id, new Date(), [second.id]))?.taskId).toBe(second.id)
    expect((await t.db.select().from(deliveries).where(eq(deliveries.id, a.id))).length).toBe(1)
  })

  it('wakes Ready tasks on removal through the API despite a wake interval', async () => {
    const { project, b, first, second, dev } = await setup()
    runner = await FakeRunner.connect(t.server!.url)
    await t.db.update(agents).set({ wakeIntervalSeconds: 3600 }).where(eq(agents.id, dev.id))
    await t.db.insert(schema.runs).values({ agentId: dev.id, projectId: project.id, taskId: first.id, role: 'developer', state: 'completed', endedAt: new Date(), queuedAt: t.clock.now })
    await t.orchestrator.scheduler.schedule()
    expect((await t.db.select().from(tasks).where(eq(tasks.id, second.id)))[0]?.leaseRunId).toBeNull()
    const response = await t.request('PUT', `/api/deliveries/${b.id}/dependencies`, { dependsOn: [] })
    expect(response.status).toBe(200)
    await vi.waitFor(async () => {
      expect((await t.db.select().from(tasks).where(eq(tasks.id, second.id)))[0]?.leaseRunId).not.toBeNull()
    }, { timeout: 5000 })
  })

  it('reports the same board-only progress used for completion', async () => {
    const { project, a, first } = await setup()
    await t.db.update(tasks).set({ status: 'merged', statusReason: null }).where(eq(tasks.id, first.id))
    for (const status of ['draft', 'backlog', 'blocked'] as const) {
      const extra = await t.createTask(project.slug)
      await t.db.update(tasks).set({ parentId: a.id, status, statusReason: status === 'blocked' ? 'Waiting for a decision' : null, ...(status === 'blocked' && { deletedAt: new Date() }) }).where(eq(tasks.id, extra.id))
    }
    const response = await t.request('GET', `/api/projects/${project.slug}/deliveries`)
    expect(await response.json()).toContainEqual(expect.objectContaining({ id: a.id, taskCount: 1, mergedCount: 1 }))
  })

  it('cascades either end and enforces primary key and no-self constraints', async () => {
    const { a, b, second, dev } = await setup()
    await expect(t.db.insert(deliveryDependencies).values({ projectId: b.projectId, parentId: a.id, dependsOnParentId: a.id })).rejects.toThrow()
    await expect(t.db.insert(deliveryDependencies).values({ projectId: b.projectId, parentId: b.id, dependsOnParentId: a.id })).rejects.toThrow()
    await t.db.delete(schema.tasks).where(eq(schema.tasks.id, a.id))
    expect(await t.db.select().from(deliveryDependencies)).toEqual([])
    expect((await claimNextTask(t.db, dev.id))?.taskId).toBe(second.id)
    const [c] = await insertDeliveries(t.db, { projectId: b.projectId, title: 'Third', createdBy: t.actor }).returning()
    await t.db.insert(deliveryDependencies).values({ projectId: b.projectId, parentId: b.id, dependsOnParentId: c!.id })
    await t.db.delete(schema.tasks).where(eq(schema.tasks.id, b.id))
    expect(await t.db.select().from(deliveryDependencies)).toEqual([])
  })

  it('turns another project\'s delivery into a 400 at every API entry point, leaving nothing written', async () => {
    const { project, a, b, first } = await setup()
    const other = await t.createProject()
    const [foreign] = await insertDeliveries(t.db, { projectId: other.id, title: 'Elsewhere', createdBy: t.actor }).returning()
    expect((await t.request('PUT', `/api/deliveries/${b.id}/dependencies`, { dependsOn: [foreign!.id] })).status).toBe(400)
    expect(await (await t.request('GET', `/api/deliveries/${b.id}`)).json()).toMatchObject({ dependsOn: [a.id] })
    expect((await t.request('PATCH', `/api/projects/${project.slug}/tasks/${first.number}`, { parentId: foreign!.id })).status).toBe(400)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks`, { type: 'task', title: 'New', parentId: foreign!.id })).status).toBe(400)
  })

  it('wakes waiting delivery tasks after the last merge despite a developer wake interval', async () => {
    const { project, first, second, dev } = await setup()
    runner = await FakeRunner.connect(t.server!.url)
    await t.db.update(agents).set({ wakeIntervalSeconds: 3600 }).where(eq(agents.id, dev.id))
    // A recent run puts this developer inside its wake interval.
    await t.db.insert(schema.runs).values({ agentId: dev.id, projectId: project.id, taskId: first.id, role: 'developer', state: 'completed', endedAt: new Date(), queuedAt: t.clock.now })
    t.github.setBranch(project.repository, 'fixture', 'abc')
    const pr = await t.github.openPullRequest(project.repository, { head: 'fixture', base: 'main', title: 'Foundation', body: '' })
    const live = t.github.pulls.get(pr.number)!
    live.merged = true
    live.mergeCommitSha = 'merged'
    await t.db.update(tasks).set({ status: 'ready_to_merge', statusReason: null, prNumber: pr.number, prUrl: pr.url, headSha: 'abc' }).where(eq(tasks.id, first.id))
    await t.orchestrator.scheduler.schedule()
    expect((await t.db.select().from(tasks).where(eq(tasks.id, second.id)))[0]?.leaseRunId).toBeNull()
    t.events.length = 0
    await t.mergePass()
    await vi.waitFor(async () => {
      expect((await t.db.select().from(tasks).where(eq(tasks.id, second.id)))[0]?.leaseRunId).not.toBeNull()
    }, { timeout: 5000 })
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ id: second.id }) }))
  })
})
