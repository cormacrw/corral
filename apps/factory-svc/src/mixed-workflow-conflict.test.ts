import { describe, expect, it } from 'vitest'
import { approveAtHead, commitOn, connectRunner, deliveryRow, events, finishHeld, fixJob, fixRuns, git, heldDelivery, humanApprovedDelivery, inbox, integrationReview, mergePasses, passCi, passes, rebases, reportFix, resolveOn, sync, t, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

describe('a conflict before approval (COR-445)', () => {
  it('carries on through integration and review, and resolves once after approval across two target moves', async () => {
    await connectRunner('r1')
    const delivery = await heldDelivery('shared.txt', 'delivery\n')
    await commitOn('main', 'shared.txt', 'target\n')
    // The rebase at this integration conflicts, and the task lands anyway
    await finishHeld(delivery, 'more.txt')

    expect((await rebases(delivery.id)).at(-1)).toMatchObject({ state: 'failed', conflictFiles: ['shared.txt'], fix: null })
    expect(await sync(delivery.id)).toEqual({ state: 'conflict_pending', files: ['shared.txt'] })
    expect((await inbox()).needsYou).toEqual([])
    expect(await events(delivery.id)).toContain('conflict_deferred')
    // The same commits aren't tried again
    const tried = (await rebases(delivery.id)).length
    await passes(2)
    expect(await rebases(delivery.id)).toHaveLength(tried)

    await integrationReview(delivery.id)
    const onto = await commitOn('main', 'other.txt', 'second move\n')
    await mergePasses(2)
    expect((await rebases(delivery.id)).at(-1)).toMatchObject({ state: 'failed', ontoSha: onto })
    expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'human_review' })
    expect(await fixRuns(delivery.id)).toEqual([])

    await approveAtHead(delivery.id)
    await mergePasses(2)
    expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'ready_to_merge' })
    const active = (await rebases(delivery.id)).at(-1)!
    expect(active).toMatchObject({ state: 'running', fix: 'conflict', conflictFiles: ['shared.txt'] })
    expect(await sync(delivery.id)).toMatchObject({ state: 'fixing', fix: 'conflict' })

    const job = await fixJob(delivery.id)
    const resolved = await resolveOn(job.branch!, active.ontoSha!, 'shared.txt', 'target\ndelivery\n')
    await reportFix(job, resolved, 'shared.txt')
    expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'ready_to_merge', prHeadSha: resolved, mergeCommitSha: null })
    expect(await sync(delivery.id)).toBeNull()

    passCi(resolved)
    await t.mergePass()
    expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
    expect(await git('show', 'main:shared.txt')).toBe('target\ndelivery')
    expect(await fixRuns(delivery.id)).toHaveLength(1)
    expect((await events(delivery.id)).filter(e => e === 'fix_started')).toHaveLength(1)
    expect((await inbox()).needsYou).toEqual([])
  })

  it('waits for a rebase when the target moves during the merge, and counts no refused merge', async () => {
    await connectRunner('r1')
    const delivery = await humanApprovedDelivery()
    passCi(delivery.head)
    const { merge } = t.github
    let merges = 0
    t.github.merge = async (...args) => {
      merges++
      return merge.apply(t.github, args)
    }
    const { checks } = t.github
    t.github.checks = async (...args) => {
      await commitOn('main', `moved-${merges}.txt`, 'moved\n')
      t.github.checks = checks
      return checks.apply(t.github, args)
    }
    await t.mergePass()
    t.github.merge = merge
    expect(merges).toBe(0)
    expect(await events(delivery.id)).not.toContain('merge_refused')
    expect((await deliveryRow(delivery.id)).reviewState).toBe('ready_to_merge')
  })
})
