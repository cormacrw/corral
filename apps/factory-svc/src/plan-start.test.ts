import { databaseFixture } from '@corral/db/testing'
import type { PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'

// Exercise the HTTP routes over a listening server and the runner protocol.
describe('idempotent, asynchronous Plan starts', () => {
  const driver = 'postgres'
  let t: TestApp
  let runner: FakeRunner
  let stream: ReadableStreamDefaultReader<string>
  let sse = ''
  let collecting: Promise<void>
  databaseFixture(driver, async () => {
    t = await createTestApp(driver, { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
    await t.request('GET', '/api/setup/clis')
    const response = await fetch(`${t.server!.url}/api/events`)
    stream = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    collecting = (async () => {
      while (true) {
        const { done, value } = await stream.read()
        if (done) break
        sse += value
      }
    })()
    await vi.waitFor(() => expect(sse).toContain('event: ready'), { timeout: 5000 })
  })
  afterAll(async () => {
    await stream?.cancel()
    await collecting
    runner?.close()
    await t?.close()
  })
  async function request(method: string, path: string, body?: unknown) {
    const response = await t.request(method, `/api${path}`, body)
    return { status: response.status, body: await response.json() as PlanSessionDetail }
  }

  it('stores the chosen id once, replies during a blocked queue, and publishes the later run and reply', async () => {
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    const id = randomUUID()
    const input = { id, projectId: project.id, text: 'Plan a small change', runtime: 'codex' }
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const turns = t.reins!.turns
    const queue = turns.queueIn.bind(turns)
    const spy = vi.spyOn(turns, 'queueIn').mockImplementation(async (...args) => {
      await gate
      return queue(...args)
    })
    const detectionCount = () => runner.received.filter(m => m.type === 'job.request' && m.job.kind === 'detect_clis').length
    const before = detectionCount()
    try {
      const [created, concurrent] = await Promise.all([request('POST', '/reins/sessions', input), request('POST', '/reins/sessions', input)])
      expect(concurrent.body.id).toBe(id)
      expect(created.status).toBe(201)
      expect(created.body).toMatchObject({ id, activeRunId: null, messages: [{ role: 'human', text: input.text }] })
      expect((await request('GET', `/reins/sessions/${id}`)).body.messages).toHaveLength(1)
      // Concurrent retries also leave the original message and turn untouched.
      const retries = await Promise.all([request('POST', '/reins/sessions', input), request('POST', '/reins/sessions', input)])
      expect(retries.map(r => r.body.id)).toEqual([id, id])
      expect(await t.db.select().from(schema.messages).where(eq(schema.messages.sessionId, id))).toHaveLength(1)
      expect(await t.db.select().from(schema.conversations).where(eq(schema.conversations.id, id))).toHaveLength(1)
      expect(await t.db.select().from(schema.turns).where(eq(schema.turns.conversationId, id))).toHaveLength(0)
      expect(detectionCount()).toBe(before)
      const other = await t.createProject()
      expect((await request('POST', '/reins/sessions', { ...input, projectId: other.id })).status).toBe(409)
      release()
      const job = await runner.nextTurn(m => m.planSessionId === id)
      await expect.poll(() => t.events.some(e => e.type === 'plan.session' && e.session.id === id && e.session.activeRunId === job.runId)).toBe(true)
      runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: 'Ready to discuss the change' }] })
      runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
      await expect.poll(() => t.events.some(e => e.type === 'plan.message' && e.message.sessionId === id && e.message.text === 'Ready to discuss the change')).toBe(true)
      await expect.poll(() => sse.includes('Ready to discuss the change')).toBe(true)
      expect((await request('POST', '/reins/sessions', input)).body.id).toBe(id)
      expect(await t.db.select().from(schema.turns).where(eq(schema.turns.conversationId, id))).toHaveLength(1)
      expect((await request('GET', `/reins/sessions/${id}`)).body.messages).toHaveLength(2)
    } finally {
      release()
      spy.mockRestore()
    }
  })

  it('publishes a durable error when queueing fails', async () => {
    const project = await t.createProject()
    const spy = vi.spyOn(t.reins!.turns, 'queueIn').mockRejectedValueOnce(new Error('Queue unavailable'))
    try {
      const id = randomUUID()
      expect((await request('POST', '/reins/sessions', { id, projectId: project.id, text: 'Try a turn' })).status).toBe(201)
      await expect.poll(() => t.events.some(e => e.type === 'plan.message' && e.message.sessionId === id && e.message.kind === 'error')).toBe(true)
      await expect.poll(() => sse.includes('Queue unavailable')).toBe(true)
      const session = await request('GET', `/reins/sessions/${id}`)
      expect(session.body.messages.at(-1)).toMatchObject({ kind: 'error', text: expect.stringContaining('Queue unavailable') })
    } finally {
      spy.mockRestore()
    }
  })

  it('refuses a runtime no runner has signed in, storing nothing', async () => {
    const project = await t.createProject()
    // Reins reads the runtimes each runner signed in from its hello
    runner.close()
    await expect.poll(() => t.reins!.turns.online()).toBe(false)
    const claudeOnly = await FakeRunner.connect(t.server!.url, [], 'r-claude', { runtimes: ['claude-code'] })
    try {
      await expect.poll(() => t.reins!.turns.online()).toBe(true)
      const result = await request('POST', '/reins/sessions', { id: randomUUID(), projectId: project.id, runtime: 'codex', text: 'Hello' })
      expect(result.status).toBe(400)
      expect(JSON.stringify(result.body)).toContain('codex')
      expect(await t.db.select().from(schema.conversations).where(eq(schema.conversations.projectId, project.id))).toHaveLength(0)
    } finally {
      claudeOnly.close()
      runner = await FakeRunner.connect(t.server!.url)
    }
  })

  it('rejects offline before storing a session', async () => {
    const project = await t.createProject()
    runner.close()
    await expect.poll(() => t.reins!.turns.online()).toBe(false)
    const id = randomUUID()
    const result = await request('POST', '/reins/sessions', { id, projectId: project.id, text: 'Offline' })
    expect(result.status).toBe(503)
    expect(result.body).toEqual({ error: { code: 'runner_offline' } })
    expect(await t.db.select().from(schema.conversations).where(eq(schema.conversations.id, id))).toHaveLength(0)
  })
})
