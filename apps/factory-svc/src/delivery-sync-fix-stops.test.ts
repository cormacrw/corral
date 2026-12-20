import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { capture, captureDelivery, commitOn, conflicted, decision, fixDelivery, fixJob, fixReport, git, humanApproved, inbox, needsYou, nextBranch, reconnectRunner, reload, resolve, runner, setFaults, t, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// Developer runs on the delivery (D29): refused candidates, the stop after three failures and decisions

describe('developer runs on the delivery', () => {
  beforeAll(reconnectRunner)

  it('sends a refused candidate back to a developer, then stops with Retry, leaving the task\'s branch alone', async () => {
    const delivery = await humanApproved(await conflicted())
    const seen: string[] = []
    const publishResults: unknown[] = []
    setFaults(async (job, real) => {
      const result = await real()
      if (job.kind === 'delivery_rebase_push') publishResults.push({ request: job, response: result })
      return result
    })
    await tick()
    let job = await fixJob(delivery.id)
    const resolved = await resolve(job.branch!, delivery.onto, delivery.file, 'target version\ndelivery version\n')
    // A real merge commit passes branch existence checks but the runner refuses it.
    const side = `side-${nextBranch()}`
    await git('branch', side, delivery.onto)
    await commitOn(side, `${side}.txt`, 'side work\n')
    await git('checkout', '--quiet', job.branch!)
    await git('merge', '--quiet', '--no-ff', side, '-m', 'Invalid merge candidate')
    const refused = await git('rev-parse', 'HEAD')
    await git('checkout', '--quiet', 'main')
    for (let n = 0; n < 3; n++) {
      seen.push(job.runId)
      expect(await fixReport(job, { behaviourChanged: false, headSha: refused, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
      await tick()
      expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
      if (n < 2) {
        job = await fixJob(delivery.id)
        // The runner's refusal names the merge commit
        expect(job.prompt).toContain(refused)
      }
    }
    expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'failed', fix: 'conflict', error: expect.stringContaining('refused') })
    await t.orchestrator.scheduler.schedule()
    expect((await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id)))).toHaveLength(3)
    const item = (await needsYou(delivery.id))
    expect(item).toMatchObject([{ id: delivery.id, type: 'delivery_conflict', stopped: { fix: 'conflict', error: expect.stringContaining('refused') } }])
    await capture('stopped-needs-you.json', { request: { method: 'GET', url: '/api/inbox' }, needsYouItem: item[0] })
    await captureDelivery('publish-refused-stopped.json', delivery.id, { publishResults, expectedDeliveryHead: delivery.head, actualDeliveryHead: await git('rev-parse', delivery.branch) })

    setFaults(null)
    expect((await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)).status).toBe(200)
    const again = await fixJob(delivery.id)
    expect(seen).not.toContain(again.runId)
    await git('branch', '-f', again.branch!, resolved)
    expect(await needsYou(delivery.id)).toEqual([])
    expect(await fixReport(again, { behaviourChanged: false, headSha: resolved, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
    await tick()
    expect(await git('rev-parse', delivery.branch)).toBe(resolved)
    await captureDelivery('publish-retry-completed.json', delivery.id, { resolved, actualDeliveryHead: await git('rev-parse', delivery.branch) })
  })

  it('stops a task with subtasks after three failed developer runs, with the failure shown and a Retry that starts another', async () => {
    const delivery = await humanApproved(await conflicted())
    await tick()
    for (let n = 0; n < 3; n++) {
      const job = await fixJob(delivery.id)
      expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'failed', summary: 'Could not do it', note: 'Gave up' })).toMatchObject({ ok: true })
    }
    await t.orchestrator.scheduler.schedule()
    expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'failed', error: expect.stringContaining('Could not do it') })
    expect((await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)).status).toBe(200)
    expect((await fixJob(delivery.id)).taskId).toBeNull()
  })

  it('escalates a product decision to the human on the same operation, and approval falls with a behaviour-changing answer', async () => {
    const delivery = await humanApproved(await conflicted())
    await tick()
    const job = await fixJob(delivery.id)
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', summary: 'The sides disagree', note: 'Needs a decision' })).toMatchObject({ ok: false, error: expect.stringContaining('decision') })
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', summary: 'The sides disagree', note: 'Needs a decision', decision })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'deciding', question: decision.question })
    expect((await inbox()).needsYou).toEqual(expect.arrayContaining([expect.objectContaining({ id: delivery.id, type: 'delivery_conflict', decision: expect.objectContaining({ question: decision.question }) })]))

    const answered = await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'decide', headSha: delivery.head, alternative: 1 })
    expect(answered.status).toBe(200)
    const next = await fixJob(delivery.id)
    expect(next.prompt).toContain('Follow the target')
    const resolved = await resolve(next.branch!, delivery.onto, delivery.file, 'target version\n')
    expect(await fixReport(next, { behaviourChanged: false, headSha: resolved, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
    await tick()
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })
  })
})
