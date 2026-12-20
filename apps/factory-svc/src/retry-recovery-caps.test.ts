import { schema } from '@corral/db'
import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { TestApp } from './test-app.ts'
import { humanInput } from './retry-recovery.ts'
import { STOP } from './run-stops.ts'
import type { FakeRunner } from './fake-runner.ts'
import { recoveryFixture } from './retry-recovery-fixture.ts'

const { tasks, runs } = schema

describe.each(['pglite', 'postgres'] as const)('no-progress recovery on %s', (driver) => {
  let t: TestApp
  let runner: FakeRunner
  const { row, assigned, fail, mine, triageTurns, finishPm, capped } = recoveryFixture(driver, (app, connected) => {
    t = app
    runner = connected
  })

  it('gives a cap with no run one triage, showing it unless a run is dispatched', async () => {
    const { project, task } = await capped()
    expect((await row(task.id)).retryStop).toMatchObject({ runId: null, capped: true, sessionId: null })
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'failed' }])
    // Juno is paused in Reins: the triage turn waits, holding its prompt
    expect((await t.request('PATCH', '/api/reins/agent', { paused: true })).status).toBe(200)
    await t.orchestrator.scheduler.schedule()
    const { sessionId } = (await row(task.id)).retryStop!
    expect(await triageTurns(sessionId!)).toMatchObject([{ state: 'queued', runnerId: null }])
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'failed' }])
    expect((await t.request('PATCH', '/api/reins/agent', { paused: false })).status).toBe(200)
    const pm = await runner.nextTurn(m => m.planSessionId === sessionId)
    expect(await mine(project.id)).toEqual([])
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'The base branch was force-pushed.' })).toMatchObject({ ok: true })
    await finishPm(pm)
    for (let i = 0; i < 2; i++) await t.orchestrator.scheduler.schedule()
    expect(await t.db.select().from(runs).where(eq(runs.taskId, task.id))).toEqual([])
    expect(await triageTurns(sessionId!)).toHaveLength(1)
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'failed', body: expect.stringContaining('The base branch was force-pushed.') }])
  })

  // Reins always has its agent now (D36): these stops end before any triage starts
  describe('before triage', () => {
    const withoutPm = <T>(work: () => Promise<T>) => work()

    it('keeps a stop visible and releases it on human input', async () => withoutPm(async () => {
      const project = await t.createProject()
      const task = await t.createTask(project.slug)
      await t.db.update(tasks).set({ status: 'in_progress', statusReason: null, retryStop: { runId: null, target: null, human: 'earlier', status: 'in_progress', capped: false, sessionId: null } }).where(eq(tasks.id, task.id))
      expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'stopped' }])
      await t.orchestrator.scheduler.schedule()
      expect((await row(task.id)).retryStop).toBeNull()
    }))

    it('releases a stop on a target change', async () => withoutPm(async () => {
      const project = await t.createProject()
      const task = await t.createTask(project.slug)
      t.github.setBranch(project.repository, project.defaultBranch, 'new-target')
      await t.db.update(tasks).set({ status: 'in_progress', retryStop: { runId: null, target: 'old-target', human: await humanInput(t.db, task.id), status: 'in_progress', capped: false, sessionId: null } }).where(eq(tasks.id, task.id))
      await t.orchestrator.scheduler.schedule()
      expect((await row(task.id)).retryStop).toBeNull()
    }))

    it('drops a stop a human already resolved, queuing no triage', async () => withoutPm(async () => {
      const { project, task } = await capped()
      await t.db.update(tasks).set({ status: 'ready', statusReason: null }).where(eq(tasks.id, task.id))
      await t.orchestrator.scheduler.schedule()
      expect((await row(task.id)).retryStop).toBeNull()
      expect(await mine(project.id)).toEqual([])
    }))
  })

  it('resolves a cap only after an explicitly authorized pending retry choice', async () => {
    const { task, job } = await assigned(1)
    await fail(job)
    const stop = (await row(task.id)).retryStop!
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'ask_question', { question: 'Blocked by exhausted recovery. Retry after the repair?', options: ['Retry', 'Leave stopped'], retryOptions: ['Retry'] })).toMatchObject({ ok: true })
    await finishPm(pm)
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text: 'Retry' })).status).toBe(201)
    await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', failedRuns: 0, retryStop: null })
    expect((await runner.next('run.assign', m => m.job.taskId === task.id)).job.role).toBe('developer')
  })

  it.each(['Leave stopped', 'Why did it fail?'])('keeps capped work stopped when the human says %s', async (text) => {
    const { task, job } = await assigned(1)
    await fail(job)
    const stop = (await row(task.id)).retryStop!
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'ask_question', { question: 'Blocked by exhausted recovery. Decision: retry or leave stopped?', recommendation: 'Retry', options: ['Retry', 'Leave stopped'], retryOptions: ['Retry'] })).toMatchObject({ ok: true })
    await finishPm(pm)
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text })).status).toBe(201)
    await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { runId: job.runId } })
    expect((await t.db.select().from(runs).where(eq(runs.taskId, task.id))).filter(r => r.role === 'developer')).toHaveLength(1)
    const continuation = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect((await mine(task.projectId))).toMatchObject([{ id: task.id, type: 'failed' }])
    await finishPm(continuation)
    expect((await mine(task.projectId))).toMatchObject([{ id: task.id, type: 'failed' }])
    // A matching word after the pending question has been answered is not authorization.
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text: 'Retry' })).status).toBe(201)
    expect((await row(task.id)).status).toBe('failed')
  })

  it.each(['capped', 'stuck'] as const)('returns unresolved %s work to Needs you after comment-only triage', async (kind) => {
    const { task, job } = await assigned(1)
    if (kind === 'capped') await fail(job)
    else {
      expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Need a format decision', summary: 'CSV or JSON?' })).toMatchObject({ ok: true })
      await t.orchestrator.scheduler.schedule()
    }
    const stop = (await row(task.id)).retryStop!
    if (kind === 'capped') {
      const transitions = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.taskId, task.id)).orderBy(asc(schema.auditLog.id))
      const entered = transitions.find(entry => entry.action === 'task.transition' && (entry.detail as { to?: string }).to === 'failed')!
      await t.db.insert(schema.inboxMessages).values({ arrival: `${task.id}:failed:audit-${entered.id}`, message: 'No findings were recorded.' }).onConflictDoUpdate({ target: schema.inboxMessages.arrival, set: { message: 'No findings were recorded.' } })
    }
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    const findings = 'The parser supports both formats. Resolve the format requirement before another attempt.'
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: findings })).toMatchObject({ ok: true })
    expect((await mine(task.projectId))).toEqual([])
    await finishPm(pm)
    for (let i = 0; i < 2; i++) {
      await t.orchestrator.scheduler.schedule()
      const items = await mine(task.projectId)
      expect(items).toMatchObject([{ id: task.id, taskId: task.id, type: kind === 'capped' ? 'failed' : 'question', body: expect.stringContaining(findings) }])
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ message: expect.stringContaining('The parser supports both formats') })
    }
    expect(await triageTurns(stop.sessionId!)).toHaveLength(1)
  })

  it('keeps a pending follow-up plan actionable instead of duplicating its capped task', async () => {
    const { task, job } = await assigned(1)
    await fail(job)
    const stop = (await row(task.id)).retryStop!
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'propose_plan', { title: 'Repair the parser', summary: 'Fix the implementation before retrying.', tasks: [{ key: 'parser', title: 'Repair the parser', type: 'bug', description: 'Read the configured target branch.', acceptanceCriteria: ['Reads the configured target branch.'] }] })).toMatchObject({ ok: true })
    await finishPm(pm)
    const items = await mine(task.projectId)
    expect(items).toMatchObject([{ id: stop.sessionId, type: 'plan_thread', status: 'needs_approval' }])
    expect(items).toHaveLength(1)
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { runId: job.runId } })
  })

  it('does not triage historic capped tasks just because the scheduler starts', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status: 'failed', statusReason: 'Failed-run cap reached (3)', failedRuns: 3 }).where(eq(tasks.id, task.id))
    await t.orchestrator.scheduler.schedule()
    expect((await row(task.id)).retryStop).toBeNull()
    expect(await t.db.select().from(runs).where(eq(runs.taskId, task.id))).toEqual([])
    expect((await mine(project.id))).toMatchObject([{ id: task.id, type: 'failed' }])
  })

  it('records a new cap reached by a reconnected exit and triages it once', async () => {
    const { project, task, job } = await assigned(1)
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    await t.db.update(runs).set({ state: 'interrupted', endedAt: t.clock.now, error: STOP.runnerRestarted }).where(eq(runs.id, job.runId))
    await t.db.update(tasks).set({ leaseRunId: null, leaseRole: null, leaseExpiresAt: null, leaseHeartbeatAt: null }).where(eq(tasks.id, task.id))
    await t.orchestrator.onRunMessage({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null }, 'recovery')
    await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { capped: true, sessionId: expect.any(String) } })
    const { sessionId } = (await row(task.id)).retryStop!
    await t.orchestrator.scheduler.schedule()
    expect(await triageTurns(sessionId!)).toHaveLength(1)
  })
})
