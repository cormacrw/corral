import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { approvalEvents, commitOn, conflictFix, conflicted, fixDelivery, fixJob, fixReport, git, humanApproved, ops, reconnectRunner, reload, t, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// Developer runs on the delivery (D29): when a conflict fix starts and what its report does

describe('developer runs on the delivery', () => {
  beforeAll(reconnectRunner)

  it('starts no fix while the task\'s PR is closed, and starts once it reopens', async () => {
    const delivery = await humanApproved(await conflicted())
    // Paused for the pass: its scheduler poke could claim the fix before the
    // PR closes
    const developers = eq(schema.agents.role, 'developer')
    await t.db.update(schema.agents).set({ paused: true }).where(developers)
    await tick()
    const { prNumber } = await reload(delivery.id)
    t.github.pulls.get(prNumber!)!.state = 'closed'
    await t.db.update(schema.agents).set({ paused: false }).where(developers)
    await t.orchestrator.scheduler.schedule()
    expect(await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))).toEqual([])
    t.github.pulls.get(prNumber!)!.state = 'open'
    expect((await fixJob(delivery.id)).parentId).toBe(delivery.id)
  })

  it('returns the task to integration review when the developer reports a behaviour change', async () => {
    const delivery = await humanApproved(await conflicted())
    const { job, resolved } = await conflictFix(delivery)
    expect(await fixReport(job, { behaviourChanged: true, headSha: resolved, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
    await tick()
    expect(await git('rev-parse', delivery.branch)).toBe(resolved)
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })
    expect((await approvalEvents(delivery.id)).at(-1)).toMatchObject({ event: 'approval_invalidated', detail: { reason: expect.stringContaining('behaviour change') } })
    expect((await fixDelivery(delivery.id)).fixes).toMatchObject([{ behaviourChanged: true, reReviewed: true }])
  })

  it('returns the task to integration review when differences go beyond the conflicted files, or the compare fails', async () => {
    const delivery = await humanApproved(await conflicted())
    const { job, resolved } = await conflictFix(delivery)
    const extra = await commitOn(job.branch!, 'unrelated.txt', 'slipped in\n')
    t.github.setBranch(TEST_REPOSITORY, job.branch!, extra)
    expect(resolved).not.toBe(extra)
    // The server knows what conflicted: the developer's list can't widen it
    expect(await fixReport(job, { behaviourChanged: false, headSha: extra, conflictedFiles: [delivery.file, 'unrelated.txt'] })).toMatchObject({ ok: true })
    await tick()
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })
    expect((await approvalEvents(delivery.id)).at(-1)).toMatchObject({ detail: { reason: expect.stringContaining('unrelated.txt') } })

    const second = await humanApproved(await conflicted())
    const fix = await conflictFix(second)
    const { compare } = t.github
    t.github.compare = async () => {
      throw new Error('GitHub is down')
    }
    onTestFinished(() => {
      t.github.compare = compare
    })
    expect(await fixReport(fix.job, { behaviourChanged: false, headSha: fix.resolved, conflictedFiles: [second.file] })).toMatchObject({ ok: true })
    await tick()
    expect(await reload(second.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })
    expect((await approvalEvents(second.id)).at(-1)).toMatchObject({ detail: { reason: expect.stringContaining('could not compare') } })
  })

  it('starts one developer run however often it is polled or the runner reconnects', async () => {
    const delivery = await humanApproved(await conflicted())
    for (let n = 0; n < 3; n++) await tick()
    const job = await fixJob(delivery.id)
    for (let n = 0; n < 3; n++) {
      await tick()
      await t.orchestrator.scheduler.schedule()
    }
    await t.orchestrator.onConnected([{ runId: job.runId, leaseEpoch: job.leaseEpoch }], 'r1')
    await t.orchestrator.scheduler.schedule()
    const live = await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))
    expect(live).toHaveLength(1)
    expect((await ops(delivery.id)).filter(o => o.fix)).toHaveLength(1)
  })
})
