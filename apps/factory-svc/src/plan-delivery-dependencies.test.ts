import type { Plan, PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { claimNextTask } from './claim.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

describe('delivery dependencies in plans', { timeout: 30_000 }, () => {
  let t: TestApp
  let runner: FakeRunner
  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
  })
  afterEach(async () => {
    await t.orchestrator.scheduler.schedule()
    await t.db.delete(schema.projects)
  })
  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  async function setup() {
    const project = await t.createProject({ repository: 'cormacrw/test-app', defaultBranch: 'main' })
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    const session = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan mobile delivery' })).json() as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    const call = (input: unknown) => runner.call(job.runId, job.leaseEpoch, 'propose_plan', input)
    const latest = async () => (await (await t.request('GET', `/api/reins/sessions/${session.id}`)).json() as PlanSessionDetail).plans.at(-1)!
    return { project, job, call, latest }
  }

  const proposal = (dependsOn: string[] | undefined = ['e1']) => ({
    title: 'Mobile delivery', summary: '',
    parents: [
      { key: 'e1', title: 'Mobile PWA', dependsOn: [] as string[] },
      { key: 'e2', title: 'Offline support', ...(dependsOn && { dependsOn }) }
    ],
    // Two subtasks each: t1 and t2 in e1, t3 and t4 in e2
    tasks: ['e1', 'e1', 'e2', 'e2'].map((parent, i) => ({ key: `t${i + 1}`, parent, title: `Build ${parent} part ${i + 1}`, description: 'Build the feature', type: 'task', acceptanceCriteria: ['Works offline'], dependsOn: [] as string[] }))
  })

  it('snapshots and inherits dependencies, approves keys and existing ids, and gates claims', async () => {
    const { project, job, call, latest } = await setup()
    const [existing] = await insertDeliveries(t.db, { projectId: project.id, title: 'Existing foundation', createdBy: t.actor }).returning()
    expect(await call(proposal(['e1', existing!.id]))).toMatchObject({ ok: true })
    const v1 = await latest()
    expect(v1.deliveries[1]?.dependsOn?.map(e => e.title)).toEqual(['Mobile PWA', 'Existing foundation'])
    expect(await t.db.select().from(schema.deliveryDependencies)).toEqual([])
    const revision = proposal()
    delete (revision.parents[1] as { dependsOn?: string[] }).dependsOn
    expect(await call(revision)).toMatchObject({ ok: true })
    const v2 = await latest()
    expect(v2.deliveries[1]?.dependsOn).toEqual(v1.deliveries[1]?.dependsOn)
    const approvedResponse = await t.request('POST', `/api/reins/plans/${v2.id}/approve`, { to: 'ready' })
    expect(approvedResponse.status).toBe(200)
    const approved = await approvedResponse.json() as Plan
    const [a, b] = approved.deliveries
    const stored = await t.db.select().from(schema.deliveryDependencies).where(eq(schema.deliveryDependencies.parentId, b!.id))
    expect(stored).toHaveLength(2)
    expect(stored).toEqual(expect.arrayContaining([
      { projectId: project.id, parentId: b!.id, dependsOnParentId: a!.id }, { projectId: project.id, parentId: b!.id, dependsOnParentId: existing!.id }
    ]))
    expect(await runner.call(job.runId, job.leaseEpoch, 'list_tasks', {})).toMatchObject({ ok: true, result: { parents: expect.arrayContaining([expect.objectContaining({ parentId: b!.id, title: 'Offline support', reviewMode: 'parent', dependsOn: [a!.id, existing!.id] })]) } })
    const [dev] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer'))
    await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
    const waiting = approved.tasks[2]!.taskId!
    expect(await claimNextTask(t.db, dev!.id, new Date(), [waiting])).toBeNull()
    await t.db.update(schema.tasks).set({ status: 'merged' }).where(inArray(schema.tasks.id, [approved.tasks[0]!.taskId!, approved.tasks[1]!.taskId!]))
    expect((await claimNextTask(t.db, dev!.id, new Date(), [waiting]))?.taskId).toBe(waiting)
  })

  it('rejects unknown, self, cyclic and task/delivery deadlocked dependencies with delivery names', async () => {
    const { call } = await setup()
    expect(await call(proposal(['missing']))).toMatchObject({ ok: false, error: expect.stringContaining('Offline support') })
    expect(await call(proposal(['e2']))).toMatchObject({ ok: false, error: expect.stringContaining('self_dependency') })
    const cycle = proposal()
    cycle.parents[0]!.dependsOn = ['e2']
    expect(await call(cycle)).toMatchObject({ ok: false, error: expect.stringContaining('Mobile PWA') })
    const deadlock = proposal()
    deadlock.tasks[0]!.dependsOn = ['t3']
    expect(await call(deadlock)).toMatchObject({ ok: false, error: expect.stringContaining('delivery_task_deadlock') })
  })

  it('revalidates dependencies at approval and leaves Drafts untouched if a prerequisite disappeared', async () => {
    const { project, call, latest } = await setup()
    const [existing] = await insertDeliveries(t.db, { projectId: project.id, title: 'Temporary foundation', createdBy: t.actor }).returning()
    expect(await call(proposal([existing!.id]))).toMatchObject({ ok: true })
    const plan = await latest()
    await t.db.delete(schema.tasks).where(eq(schema.tasks.id, existing!.id))
    const response = await t.request('POST', `/api/reins/plans/${plan.id}/approve`, { to: 'ready' })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_dependencies', problems: [expect.objectContaining({ code: 'delivery_dependency', deliveries: expect.arrayContaining(['Offline support']) })] } })
    expect((await latest()).status).toBe('proposed')
    expect((await latest()).tasks.map(t => t.status)).toEqual(['draft', 'draft', 'draft', 'draft'])
  })

  it('rejects approval atomically when a Draft moved to an external delivery creates a deadlock', async () => {
    const { project, call, latest } = await setup()
    const [existing] = await insertDeliveries(t.db, { projectId: project.id, title: 'Existing foundation', createdBy: t.actor }).returning()
    const input = proposal([])
    input.parents[0]!.dependsOn = [existing!.id]
    input.parents.splice(1, 1)
    for (const task of input.tasks) task.parent = 'e1'
    input.tasks[0]!.dependsOn = ['t2']
    expect(await call(input)).toMatchObject({ ok: true })
    const plan = await latest()
    const moved = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${plan.tasks[0]!.ref!.split('-').at(-1)}`, { parentId: existing!.id })
    expect(moved.status).toBe(200)
    // Sorted: none of these reads has an ORDER BY
    const snapshot = async () => ({
      tasks: (await t.db.select().from(schema.tasks)).sort((x, y) => x.id.localeCompare(y.id)),
      taskDependencies: (await t.db.select().from(schema.taskDependencies)).map(d => JSON.stringify(d)).sort(),
      deliveryDependencies: (await t.db.select().from(schema.deliveryDependencies)).map(d => JSON.stringify(d)).sort()
    })
    const before = await snapshot()
    const response = await t.request('POST', `/api/reins/plans/${plan.id}/approve`, { to: 'ready' })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_dependencies', problems: [expect.objectContaining({
      code: 'delivery_task_deadlock', deliveries: expect.arrayContaining(['Mobile PWA', 'Existing foundation'])
    })] } })
    expect(await snapshot()).toEqual(before)
    expect((await latest()).status).toBe('proposed')
  })

  it('allows explicitly clearing inherited dependencies without changing an earlier version', async () => {
    const { call, latest } = await setup()
    expect(await call(proposal())).toMatchObject({ ok: true })
    const v1 = await latest()
    expect(await call(proposal([]))).toMatchObject({ ok: true })
    const v2 = await latest()
    expect(v2.deliveries[1]?.dependsOn).toEqual([])
    expect((await t.db.select().from(schema.planDeliveries).where(eq(schema.planDeliveries.planId, v1.id))).find(e => e.key === 'e2')?.dependsOn).toEqual(['e1'])
  })
})
