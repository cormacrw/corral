import type { PlanSessionDetail, ServerEvent } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'

const { conversations } = schema

// A title the test answers when it chooses: the prompt it was asked with
interface Asked {
  prompt: string
  answer(text: string): void
  fail(message: string): void
}

// COR-40: a new conversation gets its fallback title at once, then a short
// one from Reins' `ask` job on a runner (the fake runner's onAsk here)
describe('session titles', () => {
  let t: TestApp
  let runner: FakeRunner
  let asks: Asked[] = []
  let waiting: ((asked: Asked) => void) | null = null

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
    runner.onAsk = prompt => new Promise((resolve, reject) => {
      const asked = { prompt, answer: resolve, fail: (message: string) => reject(new Error(message)) }
      if (waiting) {
        waiting(asked)
        waiting = null
      } else asks.push(asked)
    })
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  const titleJob = (): Promise<Asked> => {
    const queued = asks.shift()
    if (queued) return Promise.resolve(queued)
    return new Promise(resolve => waiting = resolve)
  }
  const session = (id: string) => t.request('GET', `/api/reins/sessions/${id}`).then(r => r.json()) as Promise<PlanSessionDetail>
  const sessionEvents = (id: string) => t.events.filter((e): e is Extract<ServerEvent, { type: 'plan.session' }> => e.type === 'plan.session' && e.session.id === id)

  async function endTurn(sessionId: string) {
    const job = await runner.turn(sessionId)
    runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: 'Sure' }] })
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => (await session(sessionId)).activeRunId).toBeNull()
  }

  it('shows the fallback title at once, starts the turn without waiting, then sets the model\'s title live', async () => {
    asks = []
    const project = await t.createProject()
    const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'We need a login page with email and password, plus a forgotten password flow\nMore detail' })
    expect(res.status).toBe(201)
    const created = await res.json() as PlanSessionDetail
    expect(created.title).toBe('We need a login page with email and password, plus a forgot…')
    expect(created.activeRunId).toBeNull()

    // The turn is sent while the title is still unanswered
    const request = await titleJob()
    expect((await runner.turn(created.id)).role).toBe('pm')
    expect(request.prompt).toContain('We need a login page with email and password')

    request.answer('"Login page with password reset."\n')
    await expect.poll(async () => (await session(created.id)).title).toBe('Login page with password reset')
    // The nav, header and Recent all follow this event
    expect(sessionEvents(created.id).at(-1)!.session).toMatchObject({ title: 'Login page with password reset', activeRunId: expect.any(String) })
    expect((await t.request('GET', '/api/reins/sessions').then(r => r.json()) as PlanSessionDetail[]).find(s => s.id === created.id)!.title).toBe('Login page with password reset')
  })

  it('includes the attached task in the title prompt', async () => {
    asks = []
    const project = await t.createProject()
    const task = await t.createTask(project.slug, { title: 'Dark mode toggle' })
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: '', taskRef: task.ref }).then(r => r.json()) as PlanSessionDetail
    expect(created.title).toContain(task.ref)
    const request = await titleJob()
    expect(request.prompt).toContain(task.ref)
    expect(request.prompt).toContain('Dark mode toggle')
    request.answer('Title: Refine the dark mode toggle for settings pages')
    await expect.poll(async () => (await session(created.id)).title).toBe('Refine the dark mode toggle for')
    await endTurn(created.id)
  })

  it('keeps the fallback title when the CLI fails, and the conversation still works', async () => {
    asks = []
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan billing' }).then(r => r.json()) as PlanSessionDetail
    const request = await titleJob()
    request.fail('claude exited with code 1')
    await endTurn(created.id)
    expect(await session(created.id)).toMatchObject({ title: 'Plan billing', messages: [{ role: 'human' }, { role: 'pm', text: 'Sure' }] })

    const next = await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'And invoices' })
    expect(next.status).toBe(201)
    await endTurn(created.id)
    // Only the first message asks for a title
    expect(asks).toEqual([])
    expect((await session(created.id)).title).toBe('Plan billing')
  })

  it('doesn\'t overwrite a title that changed while the model was writing it', async () => {
    asks = []
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan exports' }).then(r => r.json()) as PlanSessionDetail
    const request = await titleJob()
    await t.db.update(conversations).set({ title: 'My name for it' }).where(eq(conversations.id, created.id))
    request.answer('CSV export plan')
    await endTurn(created.id)
    // The answer has had every chance to land
    await new Promise(resolve => setTimeout(resolve, 50))
    expect((await session(created.id)).title).toBe('My name for it')
  })
})
