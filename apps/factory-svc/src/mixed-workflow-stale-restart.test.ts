import { describe, expect, it } from 'vitest'
import { approveDelivery, capture, commitOn, connectRunner, crashDuring, createDelivery, deliver, deliveryRow, events, git, history, humanApprovedDelivery, inbox, integrationReview, isAncestor, journal, merged, mergePasses, ops, passCi, passes, restart, runner, t, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

describe('restarting during a delivery rebase', () => {
  it('grants no approval to a head that moved while the server was down', async () => {
    await connectRunner()
    const delivery = await humanApprovedDelivery()
    const onto = await commitOn('main', 'target.txt', 'target\n')
    await crashDuring('delivery_rebase_push', true)
    const rebased = await git('rev-parse', delivery.branch)
    const outsider = await commitOn(delivery.branch, 'outsider.txt', 'not reviewed\n')
    passCi(outsider)

    await passes(1)
    await t.orchestrator.scheduler.schedule()
    expect((await ops(delivery.id)).at(-1)).toMatchObject({ kind: 'rebase', state: 'failed', error: 'The task\'s branch moved', resultHeadSha: rebased })
    const after = await deliveryRow(delivery.id)
    expect(after).toMatchObject({ reviewState: 'in_review', approvedHeadSha: null, approvedBaseSha: null, prHeadSha: outsider })
    await mergePasses(2)
    expect(merged).toEqual([])
    expect((await approveDelivery(delivery.id, outsider)).status).toBe(409)
    expect(await events(delivery.id)).toContain('approval_invalidated')

    await integrationReview(delivery.id)
    expect((await approveDelivery(delivery.id, delivery.head)).status).toBe(409)
    expect((await approveDelivery(delivery.id, outsider)).status).toBe(200)
    await t.mergePass()
    expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
    expect(await isAncestor(onto, 'main')).toBe(true)
    expect(await git('show', 'main:outsider.txt')).toBe('not reviewed')
    await capture('restart-stale-approval.json', { scenario: 'A rebase push landed, the server died, and someone pushed to the task\'s branch before it came back.', journal: await journal(delivery.id), approvalAfterRestart: { reviewState: after.reviewState, approvedHeadSha: after.approvedHeadSha, prHeadSha: outsider.slice(0, 8) }, mergesBeforeNewReview: 0, staleHumanApproval: 409, history: (await history(delivery.id)).map(e => `${e.actor}: ${e.text}`) })
  })

  it('refuses the verdict of an integration review cut off by a restart', async () => {
    await connectRunner()
    const delivery = await createDelivery()
    await deliver(delivery.id, 'feature.txt')
    await passes(1)
    await t.orchestrator.scheduler.schedule()
    const stale = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.role === 'reviewer')).job

    await restart()
    const verdict = await runner.call(stale.runId, stale.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'From before the crash' })
    expect(verdict).toMatchObject({ ok: false })
    expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'in_review', approvedHeadSha: null })
    expect((await inbox()).needsYou).toEqual([])

    const again = await integrationReview(delivery.id)
    expect(again.runId).not.toBe(stale.runId)
    expect((await deliveryRow(delivery.id)).reviewState).toBe('human_review')
  })
})
