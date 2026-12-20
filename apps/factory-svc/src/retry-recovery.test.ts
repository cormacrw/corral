import type { TaskInboxItem } from '@corral/contracts'
import { schema } from '@corral/db'
import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { TestApp } from './test-app.ts'
import { loadInbox } from './inbox.ts'
import type { FakeRunner } from './fake-runner.ts'
import { recoveryFixture } from './retry-recovery-fixture.ts'

const { tasks, runs, turns } = schema

describe.each(['pglite', 'postgres'] as const)('no-progress recovery on %s', (driver) => {
  let t: TestApp
  let runner: FakeRunner
  const { row, fail, stopped, mine, triageTurns, turnState, act, finishPm } = recoveryFixture(driver, (app, connected) => {
    t = app
    runner = connected
  })

  it('stops after two unchanged failures, persists one visible PM turn and resumes on a target change', async () => {
    const { task, project, pm } = await stopped()
    for (let i = 0; i < 3; i++) await t.orchestrator.scheduler.schedule()
    const history = await t.db.select().from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.number))
    expect(history.map(r => r.role)).toEqual(['developer', 'developer'])
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
    // Stopping triage must not be mistaken for new human task input or
    // cause another automatic PM turn for this episode.
    await t.reins!.turns.stop(pm.runId, 'Stopped by the human', { human: true })
    await t.orchestrator.scheduler.schedule()
    expect((await row(task.id)).retryStop).not.toBeNull()
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
    expect(pm.prompt).toContain(task.ref)
    expect(await mine(task.projectId)).toMatchObject([{ id: task.id, type: 'stopped' }])
    t.clock.now = new Date(t.clock.now.getTime() + 6 * 60_000)
    t.github.setBranch(project.repository, 'main', 'changed-target')
    await t.orchestrator.scheduler.schedule()
    const resumed = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    expect(resumed.role).toBe('developer')
    expect((await row(task.id)).retryStop).toBeNull()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  })

  it('hides a stop while Reins triages it, and shows it when Reins cannot say', async () => {
    const { task } = await stopped()
    expect((await mine(task.projectId)).map(i => i.id)).not.toContain(task.id)
    const unreachable = { triage: () => Promise.reject(new Error('Reins is down')) }
    const listed = await loadInbox(t.db, t.runner, unreachable)
    expect(listed.needsYou).toContainEqual(expect.objectContaining({ id: task.id, type: 'stopped' }))
    await t.db.update(tasks).set({ deletedAt: new Date() }).where(eq(tasks.id, task.id))
  })

  it('keeps the PM triage lease independent when resumed worker work expires', async () => {
    const { task, project, pm } = await stopped()
    t.clock.now = new Date(t.clock.now.getTime() + 6 * 60_000)
    t.github.setBranch(project.repository, 'main', 'new-target')
    await t.orchestrator.scheduler.schedule()
    await runner.next('run.assign', m => m.job.taskId === task.id)
    const expired = new Date(t.clock.now.getTime() - 1000)
    await t.db.update(tasks).set({ leaseExpiresAt: expired }).where(eq(tasks.id, task.id))
    await t.db.update(turns).set({ leaseExpiresAt: expired }).where(eq(turns.id, pm.runId))
    await t.reins!.turns.peer.runnerHeartbeat('recovery', [{ runId: pm.runId, leaseEpoch: pm.leaseEpoch }], t.clock.now.getTime())
    expect((await turnState(pm.runId)).leaseExpiresAt!.getTime()).toBeGreaterThan(t.clock.now.getTime())
    expect((await row(task.id)).leaseExpiresAt).toEqual(expired)
  })

  it('lets PM comment on implementation recovery without a human question', async () => {
    const { task, pm } = await stopped()
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'get_task', { taskRef: task.ref })).toMatchObject({ ok: true })
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'The parser uses the wrong field; propose a fix to read targetBranch before retrying.' })).toMatchObject({ ok: true })
    expect(await mine(task.projectId)).toEqual([])
    await finishPm(pm)
    for (let i = 0; i < 3; i++) await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', leaseRunId: null, retryStop: { capped: false } })
    const items = await mine(task.projectId)
    expect(items).toMatchObject([{ id: task.id, taskId: task.id, type: 'stopped', body: expect.stringContaining('The parser uses the wrong field') }])
    expect(items).toHaveLength(1)
    expect((await t.db.select().from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.number))).map(r => r.role)).toEqual(['developer', 'developer'])
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
  })

  it('says triage found nothing when no PM comment exists, and ignores findings from an earlier stop', async () => {
    const first = await stopped()
    expect(await runner.call(first.pm.runId, first.pm.leaseEpoch, 'add_comment', { taskRef: first.task.ref, body: 'Findings from the first stop.' })).toMatchObject({ ok: true })
    await finishPm(first.pm)
    expect((await act(first.task.id, { action: 'retry' })).status).toBe(200)
    await t.request('PATCH', `/api/projects/${first.project.slug}`, { failedRunCap: 9 })
    await t.orchestrator.scheduler.schedule()
    await fail((await runner.next('run.assign', m => m.job.taskId === first.task.id)).job)
    await fail((await runner.next('run.assign', m => m.job.taskId === first.task.id)).job)
    const stop = (await row(first.task.id)).retryStop!
    expect(stop.sessionId).not.toBe(first.stop.sessionId)
    await finishPm(await runner.nextTurn(m => m.planSessionId === stop.sessionId), 'Nothing to add.')
    const [item] = await mine(first.project.id) as TaskInboxItem[]
    expect(item).toMatchObject({ type: 'stopped' })
    expect(item!.body).not.toContain('Findings from the first stop')
  })

  it('keeps a stopped task in Needs you when triage fails', async () => {
    const { task, pm, stop } = await stopped()
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
    await t.orchestrator.scheduler.schedule()
    const items = await mine(task.projectId)
    expect(items.map(i => i.id).sort()).toEqual([stop.sessionId, task.id].sort())
    expect(items.find(i => i.id === task.id)).toMatchObject({ type: 'stopped' })
  })
})
