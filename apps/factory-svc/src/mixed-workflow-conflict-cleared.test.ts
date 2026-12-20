import { describe, expect, it } from 'vitest'
import { approveAtHead, commitOn, connectRunner, deliveryRow, finishHeld, fixJob, fixRuns, git, heldDelivery, integrationReview, mergePasses, passCi, rebases, reportFix, resolveOn, sync, t, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

describe('a conflict before approval (COR-445)', () => {
  it('clears the pending conflict when a later checkpoint rebases cleanly', async () => {
    await connectRunner('r1')
    const delivery = await heldDelivery('shared.txt', 'delivery\n')
    await commitOn('main', 'shared.txt', 'target\n')
    await finishHeld(delivery, 'more.txt')
    expect(await sync(delivery.id)).toMatchObject({ state: 'conflict_pending' })

    await git('rm', '--quiet', 'shared.txt')
    await git('commit', '--quiet', '-m', 'Target drops its version')
    await mergePasses(2)

    expect((await rebases(delivery.id)).at(-1)).toMatchObject({ state: 'succeeded' })
    expect(await sync(delivery.id)).toBeNull()
    expect(await fixRuns(delivery.id)).toEqual([])
  })
  it('returns the task through review and the human when approval cannot carry', async () => {
    await connectRunner('r1')
    const delivery = await heldDelivery('shared.txt', 'delivery\n')
    await commitOn('main', 'shared.txt', 'target\n')
    await finishHeld(delivery, 'more.txt')
    await integrationReview(delivery.id)
    await approveAtHead(delivery.id)
    await mergePasses(2)

    const job = await fixJob(delivery.id)
    const resolved = await resolveOn(job.branch!, (await rebases(delivery.id)).at(-1)!.ontoSha!, 'shared.txt', 'merged differently\n')
    await reportFix(job, resolved, 'shared.txt', true)
    expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })

    await mergePasses(1)
    await integrationReview(delivery.id)
    await approveAtHead(delivery.id)
    passCi(resolved)
    await t.mergePass()
    expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
    expect(await fixRuns(delivery.id)).toHaveLength(1)
  })
})
