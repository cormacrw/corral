import { requireDatabase } from '@corral/db/testing'
import type { PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

const { agents, runs, tasks, turns } = schema

describe('two-phase update hold', () => {
  let t: TestApp
  let runner: FakeRunner
  beforeEach(async ({ skip }) => {
    requireDatabase('postgres', { skip })
    t = await createTestApp('postgres', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
  })
  afterEach(async () => {
    runner?.close()
    await t?.close()
  })

  // Any scheduling pass has finished, and the runner has received all it was
  // sent: a job's answer comes back on the same socket, after them
  async function delivered() {
    await t.orchestrator.scheduler.idle
    await t.runner.requestOn('r1', { kind: 'detect_clis' })
  }
  const hold = () => t.request('POST', '/api/update-hold').then(r => r.json())
  // Juno's turns are Reins' (D36): the hold neither holds nor counts them
  async function turn(id: string) {
    return (await t.db.select().from(turns).where(eq(turns.id, id)))[0]!
  }
  async function end(job: TurnJob) {
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await vi.waitFor(async () => {
      expect((await turn(job.runId)).state).toBe('ended')
      const session = await t.request('GET', `/api/reins/sessions/${job.planSessionId}`).then(r => r.json()) as PlanSessionDetail
      expect(session.activeRunId).toBeNull()
    }, { timeout: 5000 })
  }
  async function startSession(projectId: string) {
    const res = await t.request('POST', '/api/reins/sessions', { projectId, text: 'Plan this feature' })
    expect(res.status).toBe(201)
    const created = await res.json() as PlanSessionDetail
    // Starts reply before queueing; observe the subsequent session update.
    let queued = created
    await expect.poll(async () => {
      queued = await t.request('GET', `/api/reins/sessions/${created.id}`).then(r => r.json()) as PlanSessionDetail
      return queued.activeRunId
    }).not.toBeNull()
    return queued
  }

  it.each(['developer', 'reviewer'] as const)('starts Reins turns and question replies while a %s drains, and never counts them', async (role) => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    const [agent] = await t.db.select().from(agents).where(eq(agents.role, role))
    const [worker] = await t.db.insert(runs).values({ agentId: agent!.id, projectId: project.id, taskId: task.id, role, state: 'running', leaseEpoch: 1 }).returning()
    expect(await hold()).toEqual({ busy: 1 })
    const session = await startSession(project.id)
    const job = await runner.nextTurn(m => m.runId === session.activeRunId)
    await t.runStarted(runner, job, 'pm-session')
    expect(await hold()).toEqual({ busy: 1 })
    expect(await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Which format?' })).toMatchObject({ ok: true })
    await end(job)
    // Question replies use the same message endpoint as chat
    expect((await t.request('POST', `/api/reins/sessions/${session.id}/messages`, { text: 'CSV please' })).status).toBe(201)
    const reply = await runner.nextTurn(m => m.planSessionId === session.id && m.runId !== job.runId)
    await t.runStarted(runner, reply, 'pm-session')
    await t.db.update(runs).set({ state: 'completed', endedAt: new Date() }).where(eq(runs.id, worker!.id))
    // The deploy may go ahead while Juno's turn runs
    expect(await hold()).toEqual({ busy: 0 })
    await end(reply)
    expect(await hold()).toEqual({ busy: 0 })
  })

  it('starts Reins turns once the hold has drained, and while a merge is in flight', async () => {
    const project = await t.createProject()
    const merging = vi.spyOn(t.orchestrator.merges, 'inFlight', 'get').mockReturnValue(1)
    try {
      expect(await hold()).toEqual({ busy: 1 })
      const during = await startSession(project.id)
      await end(await runner.nextTurn(m => m.runId === during.activeRunId))
      merging.mockReturnValue(0)
      expect(await hold()).toEqual({ busy: 0 })
      const after = await startSession(project.id)
      await end(await runner.nextTurn(m => m.runId === after.activeRunId))
      expect(await t.request('GET', '/api/status').then(r => r.json())).toMatchObject({ stopped: false, updating: true })
    } finally {
      merging.mockRestore()
    }
  })

  it('blocks developer, reviewer, design claims and merges in both phases', async () => {
    const project = await t.createProject()
    const active = await t.createTask(project.slug)
    const [agent] = await t.db.select().from(agents).where(eq(agents.role, 'developer'))
    const [worker] = await t.db.insert(runs).values({ agentId: agent!.id, projectId: project.id, taskId: active.id, role: 'developer', state: 'running' }).returning()
    // Hold before making tasks eligible, so the API's poke cannot claim them.
    await hold()
    for (const [type, status] of [['task', 'ready'], ['task', 'agent_review'], ['design', 'ready']] as const) {
      const task = await t.createTask(project.slug, { type })
      await t.db.update(tasks).set({ status, ...(status === 'agent_review' && { headSha: 'abc', prNumber: 41, prUrl: 'https://github.com/cormacrw/test-app/pull/41', branch: 'corral/review-me' }) }).where(eq(tasks.id, task.id))
    }
    const merge = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status: 'ready_to_merge', prNumber: 42, prUrl: 'https://github.com/cormacrw/test-app/pull/42', headSha: 'abc' }).where(eq(tasks.id, merge.id))
    for (const phase of ['draining', 'finishing']) {
      if (phase === 'finishing') await t.db.update(runs).set({ state: 'completed', endedAt: new Date() }).where(eq(runs.id, worker!.id))
      await hold()
      await t.orchestrator.scheduler.schedule()
      await t.mergePass()
      await delivered()
      expect(runner.received.filter(m => m.type === 'run.assign')).toHaveLength(0)
      expect(t.github.calls).toEqual([])
    }
  })
})
