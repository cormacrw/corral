import type { PlanSession, PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

const { agents, conversations, reinsAgent } = schema

// Each Plan session picks the PM's runtime, locked once it has messages (D18)
describe('plan session runtime', () => {
  let t: TestApp
  let runner: FakeRunner

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(agents).set({ concurrency: 50 }).where(eq(agents.role, 'pm'))
    runner = await FakeRunner.connect(t.server!.url)
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  const pmJob = async (sessionId: string): Promise<TurnJob> => await runner.nextTurn(m => m.planSessionId === sessionId)

  async function endTurn(job: TurnJob, agentSessionId: string, reply: string) {
    // The hub handles a run's messages in order, so no waits are needed between them
    runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId })
    runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: reply }] })
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => (await t.request('GET', `/api/reins/sessions/${job.planSessionId}`).then(r => r.json()) as PlanSession).activeRunId).toBeNull()
  }

  it('reads a session created without a runtime as claude-code', async () => {
    const project = await t.createProject()
    const [row] = await t.db.insert(conversations).values({ projectId: project.id, title: 'Old', createdBy: t.actor }).returning()
    expect(row!.runtime).toBe('claude-code')
    expect(await t.request('GET', `/api/reins/sessions/${row!.id}`).then(r => r.json())).toMatchObject({ runtime: 'claude-code' })
  })

  it('runs a Claude session on claude-code by default, resuming its session', async () => {
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan it' }).then(r => r.json()) as PlanSessionDetail
    expect(created.runtime).toBe('claude-code')
    const first = await pmJob(created.id)
    expect(first).toMatchObject({ runtime: 'claude-code', agentSessionId: null })
    await endTurn(first, 'claude-sess', 'Sure')
    await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'More' })
    expect(await pmJob(created.id)).toMatchObject({ runtime: 'claude-code', agentSessionId: 'claude-sess' })
  })

  it('runs every turn of a Codex session on codex, resuming the same Codex session, whatever the PM agent\'s runtime', async () => {
    const project = await t.createProject()
    const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan a login feature', runtime: 'codex' })
    expect(res.status).toBe(201)
    const created = await res.json() as PlanSessionDetail
    expect(created.runtime).toBe('codex')

    const first = await pmJob(created.id)
    expect(first).toMatchObject({ role: 'pm', runtime: 'codex', agentSessionId: null })
    // The PM's tools work the same on either runtime
    expect(await runner.call(first.runId, first.leaseEpoch, 'list_tasks', {})).toMatchObject({ ok: true, result: { tasks: [] } })
    const proposed = await runner.call(first.runId, first.leaseEpoch, 'propose_plan', {
      title: 'Login', tasks: [{ key: 't1', title: 'Form', description: 'Build it', type: 'task', acceptanceCriteria: ['It works'] }]
    })
    expect(proposed).toMatchObject({ ok: true })
    await endTurn(first, 'codex-thread-1', 'Proposed a plan')

    await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Looks close' })
    expect(await pmJob(created.id)).toMatchObject({ runtime: 'codex', agentSessionId: 'codex-thread-1' })
    const [juno] = await t.db.select().from(reinsAgent)
    expect(juno!.runtime).toBe('claude-code')
  })

  it('snapshots the model per turn and resumes the session after changing it', async () => {
    const created = await t.request('POST', '/api/reins/sessions', { text: 'Hello', model: 'opus' }).then(r => r.json()) as PlanSession
    const url = `/api/reins/sessions/${created.id}`
    const first = await pmJob(created.id)
    expect(first.model).toBe('opus')
    expect(await t.request('PATCH', url, { model: 'sonnet' }).then(r => r.json())).toMatchObject({ model: 'sonnet' })
    expect((await t.reins!.turns.find(first.runId))?.model).toBe('opus')
    await endTurn(first, 'same-session', 'Hi')
    expect(await t.request('GET', url).then(r => r.json())).toMatchObject({ model: 'sonnet' })
    await t.request('POST', `${url}/messages`, { text: 'More' })
    const second = await pmJob(created.id)
    expect(second).toMatchObject({ model: 'sonnet', agentSessionId: 'same-session' })
    await endTurn(second, 'same-session', 'Done')
    await t.request('PATCH', url, { model: null })
    await t.request('POST', `${url}/messages`, { text: 'Again' })
    expect((await pmJob(created.id)).model).toBeNull()
  })

  it('rejects foreign models at creation and when changing a conversation', async () => {
    for (const [runtime, model] of [['codex', 'opus'], ['antigravity', 'sonnet'], ['claude-code', 'gpt-6.3-astra']]) {
      const res = await t.request('POST', '/api/reins/sessions', { runtime, model, text: 'Hello' })
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: 'invalid_input', issues: [{ path: ['model'] }] } })
    }
    const [row] = await t.db.insert(conversations).values({ title: 'Empty', model: 'haiku', createdBy: t.actor }).returning()
    const url = `/api/reins/sessions/${row!.id}`
    expect(await t.request('PATCH', url, { runtime: 'codex' }).then(r => r.json())).toMatchObject({ model: null })
    expect((await t.request('PATCH', url, { model: 'haiku' })).status).toBe(400)
  })

  it('locks the runtime once the session has messages', async () => {
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Hello' }).then(r => r.json()) as PlanSessionDetail
    await endTurn(await pmJob(created.id), 'claude-locked', 'Hi')
    const res = await t.request('PATCH', `/api/reins/sessions/${created.id}`, { runtime: 'codex' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: { code: 'conflict', constraint: 'plan_session_runtime_locked' } })
    expect(await t.request('GET', `/api/reins/sessions/${created.id}`).then(r => r.json())).toMatchObject({ runtime: 'claude-code' })
    // Asking for the runtime it already has changes nothing
    expect((await t.request('PATCH', `/api/reins/sessions/${created.id}`, { runtime: 'claude-code' })).status).toBe(200)
  })

  it('changes the runtime of a session with no messages yet', async () => {
    const project = await t.createProject()
    const [row] = await t.db.insert(conversations).values({ projectId: project.id, title: 'Empty', createdBy: t.actor }).returning()
    const res = await t.request('PATCH', `/api/reins/sessions/${row!.id}`, { runtime: 'codex' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ runtime: 'codex' })
    expect((await t.db.select().from(conversations).where(eq(conversations.id, row!.id)))[0]!.runtime).toBe('codex')
  })

  it('refuses an unknown runtime, or one whose CLI the runner doesn\'t have', async () => {
    const project = await t.createProject()
    expect((await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Hi', runtime: 'gemini' })).status).toBe(400)
    // Reins reads the runtimes each runner signed in from its hello
    runner.close()
    await expect.poll(() => t.reins!.turns.online()).toBe(false)
    const claudeOnly = await FakeRunner.connect(t.server!.url, [], 'r-claude', { runtimes: ['claude-code'] })
    try {
      await expect.poll(() => t.reins!.turns.online()).toBe(true)
      const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Hi', runtime: 'codex' })
      expect(res.status).toBe(400)
      expect(JSON.stringify(await res.json())).toContain('codex')
    } finally {
      claudeOnly.close()
      runner = await FakeRunner.connect(t.server!.url)
    }
    expect(await t.db.select().from(conversations).where(eq(conversations.projectId, project.id))).toEqual([])
  })
})
