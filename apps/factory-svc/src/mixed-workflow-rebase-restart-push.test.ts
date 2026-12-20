import { describe, expect, it } from 'vitest'
import { approveDelivery, capture, commitOn, connectRunner, crashDuring, deliveryRow, events, git, humanApprovedDelivery, isAncestor, journal, log, merged, mergePasses, ops, passCi, passes, t, trailers, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

describe('restarting during a delivery rebase', () => {
  it.for([
    { kind: 'delivery_rebase_push', land: false, title: 'as the push starts' },
    { kind: 'delivery_rebase_push', land: true, title: 'after the push landed, with the answer lost' }
  ] as const)('recovers $title and keeps the approval it earned, on the new head', async ({ kind, land, title }) => {
    await connectRunner()
    const delivery = await humanApprovedDelivery()
    const onto = await commitOn('main', 'target.txt', 'target\n')

    await crashDuring(kind, land)
    const atCrash = await journal(delivery.id)
    expect((await approveDelivery(delivery.id, delivery.head)).status).toBe(409)
    // A push with no result counts as a failed attempt, which waits a minute
    await passes(1)
    t.clock.now = new Date(t.clock.now.getTime() + 120_000)
    await passes()

    const head = await git('rev-parse', delivery.branch)
    expect(await isAncestor(onto, head)).toBe(true)
    expect(head).not.toBe(delivery.head)
    expect(await git('rev-list', '--count', `${onto}..${delivery.branch}`)).toBe('1')
    expect(await trailers(delivery.branch, delivery.task.submissionId)).toHaveLength(1)
    expect((await ops(delivery.id)).filter(o => o.kind === 'rebase' && o.state === 'succeeded')).toHaveLength(1)
    expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'ready_to_merge', prHeadSha: head, approvedHeadSha: delivery.head, approvedBaseSha: onto })
    expect((await events(delivery.id)).filter(e => e === 'approval_retained')).toHaveLength(1)

    // Approval never stands in for the gates on the new head
    passCi(delivery.head)
    await mergePasses(2)
    expect(merged).toEqual([])
    passCi(head)
    await t.mergePass()
    expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
    expect(await git('show', 'main:feature.txt')).toBe('feature')
    expect(await git('show', 'main:target.txt')).toBe('target')
    await capture(`restart-rebase-${kind}-${land ? 'landed' : 'unsent'}.json`, { scenario: `The server dies ${title}. The task was human-approved before the target moved.`, journalAtCrash: atCrash, humanApprovingOldHeadDuringRecovery: 409, journalAfterRecovery: await journal(delivery.id), approval: { approvedHeadSha: delivery.head.slice(0, 8), carriedTo: head.slice(0, 8) }, mergedOnlyAfterCiOnNewHead: true, commitsOnTarget: await log('main') })
  })
})
