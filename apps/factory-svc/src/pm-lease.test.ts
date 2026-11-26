import { LEASE_DURATION_MS } from '@corral/core'
import type { PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

const { messages: conversationMessages, conversations, turns } = schema

// A turn Reins has to end itself (D36): its agent.ended will never count, so
// the conversation hears from here, and an orphan can't hold anything up
describe('turns the runner lost', () => {
  let t: TestApp
  let runner: FakeRunner

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  async function turn(): Promise<TurnJob> {
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan it' }).then(r => r.json()) as PlanSessionDetail
    return await runner.nextTurn(m => m.planSessionId === created.id)
  }

  const row = async (id: string) => (await t.db.select().from(turns).where(eq(turns.id, id)))[0]!
  const errors = (job: TurnJob) => t.db.select().from(conversationMessages).where(and(eq(conversationMessages.sessionId, job.planSessionId), eq(conversationMessages.kind, 'error')))
  const unread = async (job: TurnJob) => (await t.db.select().from(conversations).where(eq(conversations.id, job.planSessionId)))[0]!.unread
  const later = (ms: number) => {
    t.clock.now = new Date(t.clock.now.getTime() + ms)
  }

  it('expires a turn whose runner went quiet, so the conversation is free again', async () => {
    const job = await turn()
    expect((await row(job.runId)).leaseExpiresAt).toEqual(new Date(t.clock.now.getTime() + LEASE_DURATION_MS))
    later(LEASE_DURATION_MS + 1000)
    await t.reins!.tick()
    expect(await row(job.runId)).toMatchObject({ state: 'ended', exit: { kind: 'lost' }, error: expect.stringContaining('stopped reporting') })
    expect((await runner.next('run.stop', m => m.runId === job.runId)).reason).toMatch(/lease expired/i)
    expect((await errors(job)).map(m => m.text)).toEqual([expect.stringContaining('stopped reporting')])
    expect(await unread(job)).toBe(true)
    expect((await t.request('POST', `/api/reins/sessions/${job.planSessionId}/messages`, { text: 'Again' })).status).toBe(201)
    await runner.nextTurn(m => m.planSessionId === job.planSessionId)
  })

  it('keeps a turn the runner still lists in its heartbeats', async () => {
    const job = await turn()
    const first = (await row(job.runId)).leaseExpiresAt!.getTime()
    later(LEASE_DURATION_MS - 1000)
    runner.send({ type: 'heartbeat', activeRuns: [], turns: [{ runId: job.runId, leaseEpoch: job.leaseEpoch }] })
    await expect.poll(async () => (await row(job.runId)).leaseExpiresAt!.getTime()).toBeGreaterThan(first)
    later(2000)
    await t.reins!.tick()
    expect((await row(job.runId)).state).toBe('running')
  })

  it('leaves Juno\'s turn running when the kill switch stops Factory (D16, D36)', async () => {
    const job = await turn()
    await t.orchestrator.controls.stopAll(t.actor)
    expect((await row(job.runId)).state).toBe('running')
    expect(runner.received.some(m => m.type === 'run.stop' && m.runId === job.runId)).toBe(false)
    await t.orchestrator.controls.resumeAll(t.actor)
  })

  it('tells the conversation when a reconnecting runner no longer has its turn, keeping what it had said', async () => {
    const job = await turn()
    const handled = t.reins!.turns.handled(job.runId, 'agent.events')
    runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: 'Half an answer' }] })
    await handled
    await t.reins!.turns.peer.runnerConnected('r1', [])
    expect(await row(job.runId)).toMatchObject({ state: 'ended', exit: { kind: 'lost' } })
    const said = await t.db.select().from(conversationMessages).where(eq(conversationMessages.runId, job.runId))
    expect(said).toMatchObject([{ kind: 'message', text: 'Half an answer' }])
    expect(await unread(job)).toBe(true)
  })

  it('tells the conversation when a reconnecting runner had said nothing', async () => {
    const job = await turn()
    await t.reins!.turns.peer.runnerConnected('r1', [])
    expect(await row(job.runId)).toMatchObject({ state: 'ended' })
    expect(await errors(job)).toHaveLength(1)
    expect(await unread(job)).toBe(true)
  })
})
