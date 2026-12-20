import type { Inbox } from '@corral/contracts'
import { schema } from '@corral/db'
import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { TestApp } from './test-app.ts'
import type { FakeRunner } from './fake-runner.ts'
import { recoveryFixture } from './retry-recovery-fixture.ts'

const { runs } = schema

describe.each(['pglite', 'postgres'] as const)('no-progress recovery on %s', (driver) => {
  let t: TestApp
  let runner: FakeRunner
  const { row, assigned, stopped, needsYou, mine, triageTurns, turnState, act, stoppedInReview, finishPm } = recoveryFixture(driver, (app, connected) => {
    t = app
    runner = connected
  })

  it('lists an agent_review stop and retries the reviewer without moving its status', async () => {
    const { task, project, pm } = await stoppedInReview()
    await finishPm(pm)
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'stopped' }])
    const failedRuns = (await row(task.id)).failedRuns
    expect((await act(task.id, { action: 'retry' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status: 'agent_review', failedRuns, retryStop: null })
    expect((await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'reviewer' && m.job.runId !== undefined)).job.role).toBe('reviewer')
    expect(await mine(project.id)).toEqual([])
    const resolved = (await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox).resolved
    expect(resolved.some(i => i.taskId === task.id)).toBe(true)
  })

  it('keeps an agent_review stop visible after comment-only triage', async () => {
    const { task, project, pm } = await stoppedInReview()
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'The review checkout is missing the fixture.' })).toMatchObject({ ok: true })
    expect(await mine(project.id)).toEqual([])
    await finishPm(pm)
    for (let i = 0; i < 2; i++) await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'agent_review', leaseRunId: null, retryStop: { capped: false } })
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'stopped', body: expect.stringContaining('The review checkout is missing the fixture.') }])
  })

  it('keeps an agent_review stop visible when triage fails', async () => {
    const { task, project, pm, stop } = await stoppedInReview()
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
    await t.orchestrator.scheduler.schedule()
    const items = await mine(project.id)
    expect(items.map(i => i.id).sort()).toEqual([stop.sessionId, task.id].sort())
    expect(items.find(i => i.id === task.id)).toMatchObject({ type: 'stopped' })
  })

  it.each([
    ['backlog', 'backlog'],
    ['in_progress', 'in_progress'],
    ['ready', 'in_progress']
  ] as const)('resolves an idle stop to %s, clearing it', async (to, status) => {
    const { task, pm } = await stopped()
    await finishPm(pm)
    const { failedRuns } = await row(task.id)
    expect((await act(task.id, { action: 'resolve', to, text: 'Try the target branch.' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status, failedRuns, retryStop: null })
    expect(await mine(task.projectId)).toEqual([])
  })

  it('sends a stopped task back to the Backlog', async () => {
    const { task, pm } = await stopped()
    await finishPm(pm)
    expect((await act(task.id, { action: 'send_back' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status: 'backlog', retryStop: null })
    await t.orchestrator.scheduler.schedule()
    expect(await mine(task.projectId)).toEqual([])
    expect((await t.db.select().from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.number))).map(r => r.role)).toEqual(['developer', 'developer'])
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
  })

  it('carries a stopped task on with human direction, leaving the failed-run counter alone', async () => {
    const { task, pm } = await stopped()
    await finishPm(pm)
    const { failedRuns } = await row(task.id)
    expect((await act(task.id, { action: 'clarify', text: 'Read the configured target branch instead.' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', failedRuns, retryStop: null })
    await t.orchestrator.scheduler.schedule()
    expect((await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job.prompt).toContain('Read the configured target branch instead.')
  })

  it('refuses retry and the status menu on a task that is not stopped', async () => {
    const { task, project } = await assigned()
    expect((await act(task.id, { action: 'retry' })).status).toBe(409)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'release_stop', to: null })).status).toBe(400)
  })

  it('shows a structured PM question in Needs you and resumes after the human answers', async () => {
    const { task, pm, stop } = await stopped()
    const question = { question: 'Blocked: the repository is archived. Recovery cannot write to it. Decision: unarchive or move the work?', recommendation: 'Unarchive the test repository and retry.', options: ['Unarchive and retry', 'Cancel the work'], retryOptions: ['Unarchive and retry'] }
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'ask_question', question)).toMatchObject({ ok: true })
    expect((await needsYou()).find(i => i.id === stop.sessionId)).toMatchObject({ question: expect.objectContaining({ text: question.question, recommendation: question.recommendation }) })
    runner.send({ type: 'run.events', runId: pm.runId, leaseEpoch: pm.leaseEpoch, events: [{ type: 'message', text: 'Waiting for your recovery decision.' }] })
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text: 'Unarchive and retry' })).status).toBe(201)
    await t.orchestrator.scheduler.schedule()
    expect((await runner.next('run.assign', m => m.job.taskId === task.id)).job.role).toBe('developer')
  })
})
