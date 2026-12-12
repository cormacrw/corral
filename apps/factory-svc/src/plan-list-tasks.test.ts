import type { PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

interface Board {
  deliveries: { id: string, dependsOn: string[] }[]
  tasks: Record<string, unknown>[]
}

describe('list_tasks', { timeout: 30_000 }, () => {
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
    const [first] = await insertDeliveries(t.db, { projectId: project.id, title: 'First', createdBy: t.actor }).returning()
    const [second] = await insertDeliveries(t.db, { projectId: project.id, title: 'Second', createdBy: t.actor }).returning()
    await t.db.insert(schema.deliveryDependencies).values({ projectId: project.id, parentId: second!.id, dependsOnParentId: first!.id })
    const login = await t.createTask(project.slug, { title: 'Login form', type: 'task', priority: 'high', parentId: first!.id })
    const logout = await t.createTask(project.slug, { title: 'Logout button', type: 'bug', dependsOn: [login.number] })
    const shipped = await t.createTask(project.slug, { title: 'Shipped work' })
    await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, shipped.id))
    await t.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, logout.id))
    const session = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'What is on the board?' })).json() as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    const list = async (input: Record<string, unknown> = {}) => {
      const outcome = await runner.call(job.runId, job.leaseEpoch, 'list_tasks', input) as { ok: true, result: Board }
      return outcome.result
    }
    const refs = async (input: Record<string, unknown> = {}) => (await list(input)).tasks.map(row => row.ref)
    const ref = (n: number) => `${project.prefix}-${n}`
    return { list, refs, ref, first: first!, second: second!, job }
  }

  it('leaves out Merged tasks by default and returns compact rows', async () => {
    const { list, ref, first } = await setup()
    const board = await list()
    expect(board.tasks).toEqual([
      { ref: ref(1), title: 'Login form', status: 'backlog', type: 'task', priority: 'high', parentId: first.id, dependsOn: [] },
      { ref: ref(2), title: 'Logout button', status: 'ready', type: 'bug', priority: 'medium', parentId: null, dependsOn: [ref(1)] }
    ])
    await t.db.update(schema.tasks).set({ status: 'blocked', humanReview: true, statusReason: 'Needs a decision', prNumber: 1, prUrl: 'https://github.com/cormacrw/test-app/pull/1' }).where(eq(schema.tasks.parentId, first.id))
    expect((await list()).tasks[0]).toMatchObject({ humanReview: true, statusReason: 'Needs a decision', pr: 'https://github.com/cormacrw/test-app/pull/1' })
  })

  it('filters by status and query, and combines them', async () => {
    const { refs, ref } = await setup()
    expect(await refs({ status: 'ready' })).toEqual([ref(2)])
    expect(await refs({ status: ['backlog', 'ready'] })).toEqual([ref(1), ref(2)])
    expect(await refs({ status: 'merged' })).toEqual([ref(3)])
    expect(await refs({ query: 'LOGOUT' })).toEqual([ref(2)])
    expect(await refs({ query: ref(1).toLowerCase() })).toEqual([ref(1)])
    expect(await refs({ query: 'log', status: 'backlog' })).toEqual([ref(1)])
  })

  it('includes Merged tasks with includeMerged', async () => {
    const { refs, ref } = await setup()
    expect(await refs({ includeMerged: true })).toEqual([ref(1), ref(2), ref(3)])
    expect(await refs({ includeMerged: true, query: 'shipped' })).toEqual([ref(3)])
    expect(await refs({ query: 'shipped' })).toEqual([])
  })

  it('refuses a status that does not exist', async () => {
    const { job } = await setup()
    expect(await runner.call(job.runId, job.leaseEpoch, 'list_tasks', { status: 'done' })).toMatchObject({ ok: false, error: expect.stringContaining('status') })
  })
})
