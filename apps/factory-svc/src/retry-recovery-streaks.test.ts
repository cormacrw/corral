import type { Inbox } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { TestApp } from './test-app.ts'
import type { FakeRunner } from './fake-runner.ts'
import { recoveryFixture } from './retry-recovery-fixture.ts'

const { runs } = schema

describe.each(['pglite', 'postgres'] as const)('no-progress recovery on %s', (driver) => {
  let t: TestApp
  let runner: FakeRunner
  const { row, assigned, fail, stopped, triageTurns } = recoveryFixture(driver, (app, connected) => {
    t = app
    runner = connected
  })

  it('backs off unchanged-target polling while human task input remains immediate', async () => {
    const { task, project } = await stopped()
    await t.orchestrator.scheduler.schedule()
    const polls = () => t.github.calls.filter(call => call.method === 'branchHead' && call.args[0] === project.repository).length
    const before = polls()
    for (let i = 0; i < 5; i++) await t.orchestrator.scheduler.schedule()
    expect(polls()).toBe(before)
    t.clock.now = new Date(t.clock.now.getTime() + 61_000)
    await t.orchestrator.scheduler.schedule()
    expect(polls()).toBe(before + 1)
    t.clock.now = new Date(t.clock.now.getTime() + 61_000)
    await t.orchestrator.scheduler.schedule()
    expect(polls()).toBe(before + 1)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Use the alternative implementation.' })
    await t.orchestrator.scheduler.schedule()
    expect((await row(task.id)).retryStop).toBeNull()
  })

  it('releases repetition on new human task input and starts a fresh streak', async () => {
    const { task, project } = await stopped()
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Use the documented alternative implementation.' })
    await t.orchestrator.scheduler.schedule()
    const resumed = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    expect(resumed.role).toBe('developer')
    expect((await row(task.id)).retryStop).toBeNull()
    await t.request('PATCH', `/api/projects/${project.slug}`, { failedRunCap: 6 })
    await fail(resumed)
    expect((await row(task.id)).retryStop).toBeNull()
  })

  it('does not mistake a changed head or input during a run for repetition', async () => {
    const { task, project, job } = await assigned(6)
    await fail(job, 'changed-head')
    const second = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    await fail(second)
    expect((await row(task.id)).retryStop).toBeNull()
    const third = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'New information while the run is active.' })
    await fail(third)
    expect((await row(task.id)).retryStop).toBeNull()
  })

  it('measures a kept local commit from the runner checkout rather than the remote branch', async () => {
    const { task, job } = await assigned(6)
    await fail(job, 'local-progress')
    for (let attempt = 0; attempt < 2; attempt++) {
      const next = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
      runner.send({ type: 'run.started', runId: next.runId, leaseEpoch: next.leaseEpoch, agentSessionId: 'local-session', initialHeadSha: 'local-progress' })
      await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, next.runId)))[0]!.retryContext?.head).toBe('local-progress')
      await fail(next, 'local-progress')
      expect(Boolean((await row(task.id)).retryStop)).toBe(attempt === 1)
    }
  })

  it('routes a developer stuck report to PM before asking the human', async () => {
    const { task, job } = await assigned()
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Diagnosed the parser', summary: 'The parser reads the wrong field; implementation follow-up needed.' })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    const taskRow = await row(task.id)
    expect(taskRow).toMatchObject({ status: 'blocked', retryStop: { sessionId: expect.any(String) } })
    const pm = await runner.nextTurn(m => m.planSessionId === taskRow.retryStop!.sessionId)
    expect(pm.prompt).toContain(task.ref)
    expect((await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox).needsYou.some(i => i.taskId === task.id)).toBe(false)
  })

  it('puts a stuck task back to work once the PM answers its question', async () => {
    const { task, job } = await assigned()
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Which format?', summary: 'CSV or JSON?' })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    const stopped = await row(task.id)
    const pm = await runner.nextTurn(m => m.planSessionId === stopped.retryStop!.sessionId)
    runner.send({ type: 'run.started', runId: pm.runId, leaseEpoch: pm.leaseEpoch, agentSessionId: 'triage' })
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'act_on_inbox', { taskRef: task.ref, action: 'clarify', text: 'Use JSON' })).toMatchObject({ ok: true, result: { status: 'ready' } })
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ id: task.id, status: 'ready', lease: null }) }))
    await t.orchestrator.scheduler.schedule()
    await runner.next('run.assign', m => m.job.taskId === task.id && m.job.runId !== job.runId)
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', leaseRunId: expect.any(String), retryStop: null })
  })

  it('triages the failed-run cap exactly once even without a known head', async () => {
    const { task, project, job } = await assigned(1)
    await fail(job, 'new-head')
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { capped: true, sessionId: expect.any(String) } })
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Looking at this failure.' })
    t.github.setBranch(project.repository, 'main', 'changed-at-cap')
    await t.orchestrator.scheduler.schedule()
    await t.orchestrator.scheduler.schedule()
    const stop = await row(task.id)
    expect(stop.status).toBe('failed')
    expect(await triageTurns(stop.retryStop!.sessionId!)).toHaveLength(1)
  })

  it('also stops ordinary process failures when both unchanged heads are known', async () => {
    const { task, job } = await assigned(6)
    let current = job
    for (let attempt = 0; attempt < 2; attempt++) {
      runner.send({ type: 'run.ended', runId: current.runId, leaseEpoch: current.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: 'target-tip' })
      await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, current.runId)))[0]!.state).toBe('failed')
      await t.orchestrator.scheduler.schedule()
      if (!attempt) current = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    }
    expect((await row(task.id)).retryStop).toMatchObject({ sessionId: expect.any(String), capped: false })
  })

  it.each(['rate_limited', 'stopped', 'error'] as const)('%s breaks the no-progress streak without bypassing recovery', async (kind) => {
    const { task, job } = await assigned(6)
    await fail(job)
    const next = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    const exit = kind === 'rate_limited' ? { kind, resetsAt: new Date(t.clock.now.getTime() - 1000).toISOString() } : kind === 'error' ? { kind, message: 'Connection dropped' } : { kind }
    runner.send({ type: 'run.ended', runId: next.runId, leaseEpoch: next.leaseEpoch, exit, headSha: 'target-tip' })
    await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, next.runId)))[0]!.state).not.toBe('queued')
    await t.orchestrator.scheduler.schedule()
    const third = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    await fail(third)
    expect((await row(task.id)).retryStop).toBeNull()
    expect((await runner.next('run.assign', m => m.job.taskId === task.id)).job.role).toBe('developer')
  })
})
