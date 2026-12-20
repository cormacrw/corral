import type { PlanSessionDetail } from '@corral/contracts'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { FakeRunner, type TurnJob } from './fake-runner.ts'
import { createTestApp, type TestApp } from './test-app.ts'

// The PM uses other apps' tools as well as Factory's (D35): Stable's here
describe('the PM with other apps\' tools', () => {
  let t: TestApp
  let runner: FakeRunner
  let job: TurnJob
  let session: PlanSessionDetail

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url, [], 'gaming-pc')
    const project = await t.createProject({ repository: 'cormacrw/test-app', defaultBranch: 'main' })
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    session = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'How are the machines?' })).json() as PlanSessionDetail
    job = await runner.nextTurn(m => m.planSessionId === session.id)
    runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: 's1' })
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  it('is offered Stable\'s tools with its turn, after Reins\' and Factory\'s', () => {
    const offered = job.start.tools.map(tool => `${tool.app}.${tool.name}:${tool.confirm}`)
    expect(offered.filter(tool => tool.startsWith('stable.'))).toEqual([
      'stable.stable_list_machines:never', 'stable.stable_pause_machine:always', 'stable.stable_resume_machine:always', 'stable.stable_update_machine:always', 'stable.stable_forget_machine:always'
    ])
    expect(offered).toEqual(expect.arrayContaining(['reins.ask_question:never', 'factory.list_tasks:never', 'factory.delete_task:always']))
  })

  it('lists the machines straight away', async () => {
    expect(await runner.call(job.runId, job.leaseEpoch, 'stable_list_machines', {})).toMatchObject({ ok: true, result: [expect.objectContaining({ id: 'gaming-pc', online: true, slots: 10 })] })
  })

  it('keeps the current Chat turn alive while confirmed pauses prevent new turns until confirmed resume', async () => {
    for (const action of ['pause', 'resume'] as const) {
      const proposed = await runner.call(job.runId, job.leaseEpoch, `stable_${action}_machine`, { machine: 'gaming-pc' }) as { result: { actionId: string, confirmationPending: boolean } }
      expect(proposed.result.confirmationPending).toBe(true)
      expect(t.reins!.turns.online()).toBe(action === 'pause')
      const confirmed = await t.request('POST', `/api/reins/sessions/${session.id}/actions/${proposed.result.actionId}`, { decision: 'confirm' })
      expect(await confirmed.json()).toMatchObject({ pendingAction: { status: 'confirmed' } })
      expect(t.reins!.turns.online()).toBe(action === 'resume')
      expect(await runner.call(job.runId, job.leaseEpoch, 'stable_list_machines', {})).toMatchObject({ ok: true, result: [{ paused: action === 'pause' }] })
    }
  })

  it('updates a machine only once the human confirms the card', async () => {
    const proposed = await runner.call(job.runId, job.leaseEpoch, 'stable_update_machine', { machine: 'gaming-pc' }) as { ok: true, result: { actionId: string, confirmationPending: boolean } }
    expect(proposed.result.confirmationPending).toBe(true)
    expect(t.runner.status().runners[0]).toMatchObject({ draining: false })
    const detail = await (await t.request('GET', `/api/reins/sessions/${session.id}`)).json() as PlanSessionDetail
    expect(detail.messages.find(m => m.pendingAction?.status === 'pending')?.pendingAction).toMatchObject({ summary: expect.stringContaining('Update gaming-pc') })

    const confirmed = await t.request('POST', `/api/reins/sessions/${session.id}/actions/${proposed.result.actionId}`, { decision: 'confirm' })
    expect(await confirmed.json()).toMatchObject({ pendingAction: { status: 'confirmed' } })
    await vi.waitFor(() => expect(t.runner.status().runners[0]).toMatchObject({ draining: true, updateRequested: true }))
    await runner.next('runner.drain')
  })

  it('refuses a tool no app offers', async () => {
    expect(await runner.call(job.runId, job.leaseEpoch, 'docs_search', {})).toMatchObject({ ok: false })
  })
})
