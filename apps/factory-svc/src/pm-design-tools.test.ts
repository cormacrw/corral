import type { DesignVersion, PlanSessionDetail } from '@corral/contracts'
import { DesignLinkError } from '@corral/contracts/app-links'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

// Send to Factory from the PM (D41, D30): a confirm card, and only the
// human's Confirm freezes the version
describe('send_to_factory', () => {
  let t: TestApp
  let runner: FakeRunner
  let job: TurnJob
  let session: PlanSessionDetail
  const sessionId = '0b7c2f7e-1d1a-4c2b-9a51-3f1d2b8a9c01'
  const sent: DesignVersion = {
    id: 'version-1', sessionId, number: 2, note: 'Ship it', branch: 'design/header', commit: 'abc123', sentAt: new Date(0).toISOString(),
    covers: [], screenshots: 1, planSessionId: 'plan-session-1', tasks: []
  }

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    session = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Send the header design' })).json() as PlanSessionDetail
    job = await runner.nextTurn(m => m.planSessionId === session.id)
    runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: 'send-to-factory-session' })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  const link = () => t.orchestrator.design()!
  const resolve = (id: string, decision: 'confirm' | 'cancel') => t.request('POST', `/api/reins/sessions/${session.id}/actions/${id}`, { decision })
  const detail = async () => (await t.request('GET', `/api/reins/sessions/${session.id}`)).json() as Promise<PlanSessionDetail>

  it('posts a confirm card and sends nothing until the human confirms', async () => {
    vi.spyOn(link(), 'listVersions').mockResolvedValue([{ ...sent, number: 1 }])
    const send = vi.spyOn(link(), 'sendVersion').mockResolvedValue(sent)
    const response = await runner.call(job.runId, job.leaseEpoch, 'send_to_factory', { sessionId, note: 'Ship it' })
    expect(response).toMatchObject({ ok: true, result: { confirmationPending: true } })
    const { actionId, summary } = (response as { result: { actionId: string, summary: string } }).result
    expect(summary).toContain(sessionId)
    expect(summary).toContain('v2')
    expect((await detail()).messages.find(m => m.id === actionId)).toMatchObject({ kind: 'confirmation', pendingAction: { status: 'pending', tool: 'send_to_factory', input: { sessionId } } })
    expect(send).not.toHaveBeenCalled()

    expect((await resolve(actionId, 'confirm')).status).toBe(200)
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(sessionId, 'Ship it'))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when the human cancels', async () => {
    vi.spyOn(link(), 'listVersions').mockResolvedValue([])
    const send = vi.spyOn(link(), 'sendVersion').mockResolvedValue(sent)
    const response = await runner.call(job.runId, job.leaseEpoch, 'send_to_factory', { sessionId })
    const { actionId } = (response as { result: { actionId: string } }).result
    expect((await resolve(actionId, 'cancel')).status).toBe(200)
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses a session Design doesn\'t know, with Design\'s reason', async () => {
    vi.spyOn(link(), 'listVersions').mockRejectedValue(new DesignLinkError(404, 'not_found', 'No such session'))
    const response = await runner.call(job.runId, job.leaseEpoch, 'send_to_factory', { sessionId })
    expect(response).toMatchObject({ ok: false })
    expect(JSON.stringify(response)).toContain('No such session')
  })
})
