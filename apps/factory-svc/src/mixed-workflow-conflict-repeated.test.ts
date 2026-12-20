import { describe, expect, it } from 'vitest'
import { approveAtHead, commitOn, connectRunner, deliveryRow, finishHeld, fixJob, fixRuns, git, heldDelivery, integrationReview, mergePasses, passCi, rebases, reportFix, resolveOn, t, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

describe('a conflict before approval (COR-445)', () => {
  it('sends a second conflict during final resolution the same way, and never merges it unresolved', async () => {
    await connectRunner('r1')
    const delivery = await heldDelivery('shared.txt', 'delivery\n')
    await commitOn('main', 'shared.txt', 'target\n')
    await finishHeld(delivery, 'more.txt')
    await integrationReview(delivery.id)
    await approveAtHead(delivery.id)
    await mergePasses(2)

    const job = await fixJob(delivery.id)
    const active = (await rebases(delivery.id)).at(-1)!
    const resolved = await resolveOn(job.branch!, active.ontoSha!, 'shared.txt', 'target\ndelivery\n')
    await commitOn('main', 'shared.txt', 'target again\n')
    await reportFix(job, resolved, 'shared.txt')
    passCi(resolved)
    await mergePasses(2)

    expect((await deliveryRow(delivery.id)).reviewState).toBe('ready_to_merge')
    const second = (await rebases(delivery.id)).at(-1)!
    expect(second).toMatchObject({ state: 'running', fix: 'conflict', expectedTargetSha: resolved })

    const again = await fixJob(delivery.id)
    const final = await resolveOn(again.branch!, second.ontoSha!, 'shared.txt', 'target again\ndelivery\n')
    await reportFix(again, final, 'shared.txt')
    expect((await deliveryRow(delivery.id)).reviewState).toBe('ready_to_merge')
    passCi(final)
    await t.mergePass()
    expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
    expect(await git('show', 'main:shared.txt')).toBe('target again\ndelivery')
    expect(await fixRuns(delivery.id)).toHaveLength(2)
  })
})
