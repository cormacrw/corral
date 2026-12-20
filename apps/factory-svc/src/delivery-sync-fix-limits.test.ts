import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { captureDelivery, conflicted, fixDelivery, fixJob, humanApproved, ops, reconnectRunner, runner, t, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// Developer runs on the delivery (D29): stops, saved work and runs lost to the runner

describe('developer runs on the delivery', () => {
  beforeAll(reconnectRunner)

  it('holds a human-stopped task fix until Retry and preserves saving work through heartbeats and reconnects', async () => {
    const delivery = await humanApproved(await conflicted())
    await tick()
    const job = await fixJob(delivery.id)
    await t.orchestrator.onRunMessage({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: 'delivery-saving' }, 'r1')
    expect((await t.request('POST', `/api/runs/${job.runId}/stop`)).status).toBe(200)
    expect(await runner.next('run.stop', m => m.runId === job.runId)).toMatchObject({ keepWork: true })
    for (let n = 0; n < 5; n++) {
      await tick()
      await t.orchestrator.scheduler.schedule()
      expect((await t.request('POST', `/api/runs/${job.runId}/stop`)).status).toBe(409)
    }
    expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'failed', error: expect.stringContaining('stopped by a human') })
    expect((await ops(delivery.id))[0]!.fixAttempts).toBe(0)
    expect(await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))).toHaveLength(1)
    const active = [{ runId: job.runId, leaseEpoch: job.leaseEpoch }]
    await t.orchestrator.onHeartbeat(active, 'r1')
    await t.orchestrator.onConnected(active, 'r1')
    // A round-trip tool response follows any earlier stop on this socket.
    await runner.call(job.runId, job.leaseEpoch, 'get_task', {})
    expect(runner.received.filter(m => m.type === 'run.stop' && m.runId === job.runId)).toEqual([])
    await captureDelivery('human-stop-held.json', delivery.id, { operation: (await ops(delivery.id))[0] })
    expect((await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)).status).toBe(200)
    expect((await fixJob(delivery.id)).runId).not.toBe(job.runId)
    await t.orchestrator.onHeartbeat(active, 'r1')
    expect((await runner.next('run.stop', m => m.runId === job.runId)).keepWork).toBeUndefined()
  })

  it('preserves saving work during the kill switch without spending an attempt', async () => {
    const delivery = await humanApproved(await conflicted())
    await tick()
    const job = await fixJob(delivery.id)
    await t.orchestrator.onRunMessage({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: 'delivery-kill-saving' }, 'r1')
    await t.orchestrator.controls.stopAll(t.actor)
    expect(await runner.next('run.stop', m => m.runId === job.runId)).toMatchObject({ keepWork: true })
    const active = [{ runId: job.runId, leaseEpoch: job.leaseEpoch }]
    await t.orchestrator.onHeartbeat(active, 'r1')
    await t.orchestrator.onConnected(active, 'r1')
    await runner.call(job.runId, job.leaseEpoch, 'get_task', {})
    expect(runner.received.filter(m => m.type === 'run.stop' && m.runId === job.runId)).toEqual([])
    expect((await ops(delivery.id))[0]!.fixAttempts).toBe(0)
    await t.orchestrator.controls.resumeAll(t.actor)
    expect((await fixJob(delivery.id)).runId).not.toBe(job.runId)
  })

  it.each(['lease expiry', 'runner shutdown', 'reconciled failure'] as const)('bounds task fixes lost to %s, counting each run once', async (cause) => {
    const delivery = await humanApproved(await conflicted())
    await tick()
    for (let n = 0; n < 3; n++) {
      const job = await fixJob(delivery.id)
      if (cause === 'lease expiry') {
        t.clock.now = new Date(t.clock.now.getTime() + 16 * 60_000)
        await t.orchestrator.leases.sweepLeases()
        await t.orchestrator.leases.sweepLeases()
      } else if (cause === 'runner shutdown') {
        await t.orchestrator.onRunMessage({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, headSha: null, exit: { kind: 'runner_shutdown' } }, 'r1')
      } else {
        await t.orchestrator.onConnected([], 'r1')
        const ended = { type: 'run.ended' as const, runId: job.runId, leaseEpoch: job.leaseEpoch, headSha: null, exit: { kind: 'exited' as const, code: 1 } }
        await t.orchestrator.onRunMessage(ended, 'r1')
        await t.orchestrator.onRunMessage(ended, 'r1')
      }
      expect((await ops(delivery.id))[0]!.fixAttempts).toBe(n + 1)
    }
    await t.orchestrator.scheduler.schedule()
    expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'failed', error: expect.stringContaining('3 times') })
    expect(await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))).toHaveLength(3)
    await captureDelivery(`bounded-${cause.replaceAll(' ', '-')}.json`, delivery.id, { operation: (await ops(delivery.id))[0] })
    expect((await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)).status).toBe(200)
    expect((await fixJob(delivery.id)).taskId).toBeNull()
  })
})
