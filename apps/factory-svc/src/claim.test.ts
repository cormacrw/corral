import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { claimNextTask, PLACE_BATCH, type Place } from './claim.ts'
import { claimFixture } from './claim-fixture.ts'
import type { TestApp } from './test-app.ts'
import { insertDeliveries } from './test-deliveries.ts'

const { agents, auditLog, runs, tasks } = schema

// Review rounds and the concurrent claims are in claim-reviews.test.ts
describe.each(['pglite', 'postgres'] as const)('claimNextTask on %s', (driver) => {
  let t: TestApp
  const { developer, projectWithReadyTasks, taskRow } = claimFixture(driver, (app) => {
    t = app
  })

  it('never gives the librarian a board review', async () => {
    const project = await projectWithReadyTasks(1)
    const task = await taskRow(project, 1)
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'head' }).where(eq(tasks.id, task.id))
    const [librarian] = await t.db.select().from(agents).where(eq(agents.role, 'librarian'))
    expect(await claimNextTask(t.db, librarian!.id)).toBeNull()
    const reviewer = await developer(1, { role: 'reviewer' })
    expect(await claimNextTask(t.db, reviewer)).toMatchObject({ taskId: task.id })
  })

  it('separates design authors from implementation authors, including paused designers', async () => {
    const project = await projectWithReadyTasks(2)
    const design = await taskRow(project, 1)
    const normal = await taskRow(project, 2)
    await t.db.update(tasks).set({ type: 'design' }).where(eq(tasks.id, design.id))
    const dev = await developer(5)
    const designer = await developer(5, { role: 'designer', paused: true })
    expect(await claimNextTask(t.db, dev)).toMatchObject({ taskId: normal.id })
    expect(await claimNextTask(t.db, dev)).toBeNull()
    expect(await claimNextTask(t.db, designer)).toBeNull()
    expect(await taskRow(project, 1)).toMatchObject({ status: 'ready', leaseRunId: null })
    // Leave implementation work unleased while the designer is free.
    const extra = await t.createTask(project.slug)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${extra.number}/transitions`, { type: 'approve' })
    await t.db.update(agents).set({ paused: false }).where(eq(agents.id, designer))
    expect(await claimNextTask(t.db, designer)).toMatchObject({ taskId: design.id })
    expect(await claimNextTask(t.db, designer)).toBeNull()
    const detail = await t.request('GET', `/api/projects/${project.slug}/tasks/1`).then(r => r.json())
    expect(detail).toMatchObject({ developer: { id: designer }, lease: { agentId: designer, role: 'designer' } })
  })

  it.each([0, 1])('makes designers wait for task and delivery dependencies at epoch %i', async (leaseEpoch) => {
    const project = await projectWithReadyTasks(2)
    const dependency = await taskRow(project, 1)
    const design = await taskRow(project, 2)
    const [upstream] = await insertDeliveries(t.db, { projectId: project.id, title: 'Upstream', createdBy: t.actor }).returning()
    const [downstream] = await insertDeliveries(t.db, { projectId: project.id, title: 'Downstream', createdBy: t.actor }).returning()
    await t.db.update(tasks).set({ parentId: upstream!.id }).where(eq(tasks.id, dependency.id))
    await t.db.update(tasks).set({ type: 'design', leaseEpoch, parentId: downstream!.id }).where(eq(tasks.id, design.id))
    await t.db.insert(schema.taskDependencies).values({ projectId: project.id, taskId: design.id, dependsOnId: dependency.id })
    await t.db.insert(schema.deliveryDependencies).values({ projectId: project.id, parentId: downstream!.id, dependsOnParentId: upstream!.id })
    const designer = await developer(5, { role: 'designer' })
    expect(await claimNextTask(t.db, designer)).toBeNull()
    // Remove the task dependency: the delivery dependency still blocks it.
    await t.db.delete(schema.taskDependencies).where(eq(schema.taskDependencies.taskId, design.id))
    expect(await claimNextTask(t.db, designer)).toBeNull()
    await t.db.update(tasks).set({ status: 'merged' }).where(eq(tasks.id, dependency.id))
    expect(await claimNextTask(t.db, designer)).toMatchObject({ taskId: design.id, status: 'in_progress' })
  })

  it('moves a Ready task to In progress with a lease, a run and an audit entry', async () => {
    const project = await projectWithReadyTasks(1)
    const agentId = await developer()
    const now = new Date('2026-10-27T12:00:00Z')

    const claim = await claimNextTask(t.db, agentId, now)
    const task = await taskRow(project, 1)
    expect(claim).toMatchObject({ taskId: task.id, leaseEpoch: 1, status: 'in_progress' })
    expect(task).toMatchObject({
      status: 'in_progress',
      leaseEpoch: 1,
      leaseRunId: claim!.runId,
      leaseRole: 'developer',
      leaseExpiresAt: new Date('2026-10-27T12:15:00Z')
    })

    const [run] = await t.db.select().from(runs).where(eq(runs.id, claim!.runId))
    expect(run).toMatchObject({ agentId, taskId: task.id, state: 'queued', leaseEpoch: 1 })

    const [audit] = await t.db.select().from(auditLog)
      .where(and(eq(auditLog.taskId, task.id), eq(auditLog.action, 'task.claimed')))
    expect(audit).toMatchObject({ actor: { kind: 'system', component: 'scheduler' }, detail: { from: 'ready', to: 'in_progress', leaseEpoch: 1 } })
  })

  it('exposes the second developer holding the lease in API tasks and live updates', async () => {
    const project = await projectWithReadyTasks(1)
    // Atlas is the first developer seeded by createTestApp.
    const agentId = await developer(1, { runtime: 'codex' })
    const claim = await claimNextTask(t.db, agentId)
    const expected = { agentId, runId: claim!.runId, role: 'developer' }
    const path = `/api/projects/${project.slug}/tasks`
    const detail = await t.request('GET', `${path}/1`)
    expect(await detail.json()).toMatchObject({ lease: expected })
    const list = await t.request('GET', path)
    expect(await list.json()).toMatchObject([{ lease: expected }])
    t.events.length = 0
    await t.request('PATCH', `${path}/1`, { title: 'Leased by the second developer' })
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ lease: expect.objectContaining(expected) }) }))
  })

  it('lets a Codex developer added through the API claim Ready tasks like Atlas', async () => {
    vi.spyOn(t.runner, 'detectClis').mockResolvedValue({ kind: 'detect_clis', clis: [
      { id: 'claude', version: '2.1.312', signedIn: true },
      { id: 'codex', version: '0.165.0', signedIn: true }
    ] } as never)
    const res = await t.request('POST', '/api/agents', { name: `Orion ${driver}`, role: 'developer', runtime: 'codex', concurrency: 1 })
    vi.restoreAllMocks()
    expect(res.status).toBe(201)
    const { id: agentId } = await res.json() as { id: string }
    const project = await projectWithReadyTasks(2)

    const claim = await claimNextTask(t.db, agentId)
    expect(claim).toMatchObject({ taskId: (await taskRow(project, 1)).id, leaseEpoch: 1, status: 'in_progress' })
    const [run] = await t.db.select().from(runs).where(eq(runs.id, claim!.runId))
    expect(run).toMatchObject({ agentId, role: 'developer', state: 'queued' })
    // Its concurrency limit applies like any other agent's
    expect(await claimNextTask(t.db, agentId)).toBeNull()
  })

  it('finds nothing when only Backlog tasks exist', async () => {
    const project = await t.createProject()
    await t.createTask(project.slug)
    expect(await claimNextTask(t.db, await developer())).toBeNull()
  })

  it('waits until every dependency is Merged', async () => {
    const project = await t.createProject()
    await t.createTask(project.slug)
    await t.createTask(project.slug, { dependsOn: [1] })
    await t.request('POST', `/api/projects/${project.slug}/tasks/2/transitions`, { type: 'approve' })
    const agentId = await developer(5)

    expect(await claimNextTask(t.db, agentId)).toBeNull()
    await t.db.update(tasks).set({ status: 'merged' }).where(eq(tasks.id, (await taskRow(project, 1)).id))
    expect((await claimNextTask(t.db, agentId))?.taskId).toBe((await taskRow(project, 2)).id)
  })

  it('skips paused projects and paused tasks', async () => {
    const paused = await projectWithReadyTasks(1)
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, paused.id))
    const project = await projectWithReadyTasks(1)
    await t.db.update(tasks).set({ paused: true }).where(eq(tasks.id, (await taskRow(project, 1)).id))
    expect(await claimNextTask(t.db, await developer())).toBeNull()
  })

  it('takes urgent work first', async () => {
    const project = await projectWithReadyTasks(3, ['low', 'urgent', 'medium'])
    const claim = await claimNextTask(t.db, await developer())
    expect(claim?.taskId).toBe((await taskRow(project, 2)).id)
  })

  it('orders developer claims by priority, prior claims, age and id', async () => {
    const project = await projectWithReadyTasks(6, ['medium', 'medium', 'medium', 'medium', 'high', 'medium'])
    const rows = await Promise.all([1, 2, 3, 4, 5, 6].map(n => taskRow(project, n)))
    for (const [i, row] of rows.entries()) {
      await t.db.update(tasks).set({
        leaseEpoch: i === 1 || i === 2 || i === 5 ? 1 : 0,
        createdAt: new Date(i === 3 || i === 5 ? '2026-10-02' : i === 1 || i === 2 ? '2026-10-03' : '2026-10-01')
      }).where(eq(tasks.id, row.id))
    }
    const agentId = await developer(6)
    const claimed: string[] = []
    for (let i = 0; i < rows.length; i++) claimed.push((await claimNextTask(t.db, agentId))!.taskId)
    const byId = (a: typeof rows[number], b: typeof rows[number]) => a.id.localeCompare(b.id)
    expect(claimed).toEqual([
      rows[4]!.id, rows[5]!.id,
      ...[rows[1]!, rows[2]!].sort(byId).map(r => r.id),
      rows[0]!.id, rows[3]!.id
    ])
  })

  it('keeps reviewer claims ordered by priority, age and id', async () => {
    const project = await projectWithReadyTasks(4, ['medium', 'medium', 'high', 'medium'])
    const rows = await Promise.all([1, 2, 3, 4].map(n => taskRow(project, n)))
    for (const [i, row] of rows.entries()) {
      await t.db.update(tasks).set({
        status: 'agent_review', headSha: 'review-head',
        createdAt: new Date(i === 0 ? '2026-10-02' : '2026-10-01')
      }).where(eq(tasks.id, row.id))
    }
    const reviewer = await developer(4, { role: 'reviewer' })
    const claimed: string[] = []
    for (let i = 0; i < rows.length; i++) claimed.push((await claimNextTask(t.db, reviewer))!.taskId)
    expect(claimed).toEqual([
      rows[2]!.id,
      ...[rows[1]!, rows[3]!].sort((a, b) => a.id.localeCompare(b.id)).map(r => r.id),
      rows[0]!.id
    ])
  })

  it('skips a returning Ready task with an unmerged dependency', async () => {
    const project = await projectWithReadyTasks(2)
    const blocked = await taskRow(project, 1)
    const ready = await taskRow(project, 2)
    const dependency = await t.createTask(project.slug)
    await t.db.insert(schema.taskDependencies).values({ projectId: project.id, taskId: blocked.id, dependsOnId: dependency.id })
    await t.db.update(tasks).set({ leaseEpoch: 1 }).where(eq(tasks.id, blocked.id))

    expect(await claimNextTask(t.db, await developer())).toMatchObject({ taskId: ready.id })
    expect((await taskRow(project, 1)).leaseRunId).toBeNull()
  })

  it('stops at the agent’s concurrency limit', async () => {
    await projectWithReadyTasks(2)
    const agentId = await developer(1)
    expect(await claimNextTask(t.db, agentId)).not.toBeNull()
    expect(await claimNextTask(t.db, agentId)).toBeNull()
  })

  it('claims nothing for a paused agent or one waiting on a usage limit (D3)', async () => {
    await projectWithReadyTasks(1)
    const now = new Date('2026-10-27T12:00:00Z')
    expect(await claimNextTask(t.db, await developer(1, { paused: true }), now)).toBeNull()
    expect(await claimNextTask(t.db, await developer(1, { pausedUntil: new Date('2026-10-27T15:00:00Z') }), now)).toBeNull()
    expect(await claimNextTask(t.db, await developer(1, { pausedUntil: new Date('2026-10-27T11:00:00Z') }), now)).not.toBeNull()
  })

  it('keeps looking past a full batch of tasks no runner can take', async () => {
    // Older Ready work follows more than a page of unplaceable returning
    // tasks at the same priority, including tied timestamps.
    const project = await projectWithReadyTasks(1)
    const runnable = await taskRow(project, 1)
    const blocked = PLACE_BATCH + 3
    await t.db.insert(tasks).values(Array.from({ length: blocked }, (_, i) => ({
      projectId: project.id, number: i + 2, title: `Waiting ${i + 2}`, type: runnable.type, status: 'ready' as const, leaseEpoch: 1, priority: 'medium' as const, createdBy: runnable.createdBy, createdAt: new Date('2099-01-01')
    })))
    const tried: string[] = []
    const place: Place = async (_tx, task) => {
      tried.push(task.id)
      return task.id === runnable.id ? 'runner-b' : null
    }

    const claim = await claimNextTask(t.db, await developer(), new Date(), undefined, [], place)
    expect(claim).toMatchObject({ taskId: runnable.id, runnerId: 'runner-b' })
    const waiting = await t.db.select().from(tasks).where(and(eq(tasks.projectId, project.id), eq(tasks.status, 'ready')))
    expect(tried).toEqual([...waiting.filter(r => r.id !== runnable.id).sort((a, b) => a.id.localeCompare(b.id)).map(r => r.id), runnable.id])
    expect(new Set(tried).size).toBe(blocked + 1)
    expect((await taskRow(project, 2)).leaseRunId).toBeNull()
  })

  it('gives a returning Ready task a new lease and a higher epoch', async () => {
    await projectWithReadyTasks(1)
    const first = await claimNextTask(t.db, await developer())
    // The run ends, e.g. changes were requested: the task waits in Ready (D10)
    await t.db.update(runs).set({ state: 'completed', endedAt: new Date() }).where(eq(runs.id, first!.runId))
    await t.db.update(tasks).set({ status: 'ready', leaseRunId: null, leaseRole: null, leaseExpiresAt: null }).where(eq(tasks.id, first!.taskId))

    const second = await claimNextTask(t.db, await developer())
    expect(second).toMatchObject({ taskId: first!.taskId, leaseEpoch: 2, status: 'in_progress' })
  })
})
