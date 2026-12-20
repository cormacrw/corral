import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { approved, capture, commitOn, conflicted, createDelivery, deliveryApi, git, humanApproved, isAncestor, journal, needsYou, nextBranch, ops, project, reload, runner, setFaults, t, taskRow, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

it('rebases an active task at the next task integration, with no hand-off and no task PR', async () => {
  const delivery = await createDelivery()
  const landed = await commitOn('main', 'landed.txt', 'from another team\n')
  const task = await approved(delivery, 'a.txt')
  await tick()

  expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  const head = await git('rev-parse', delivery.branch)
  expect(await isAncestor(landed, head)).toBe(true)
  expect((await git('ls-tree', '--name-only', delivery.branch)).split('\n')).toEqual(expect.arrayContaining(['landed.txt', 'a.txt', `${delivery.branch}.txt`]))
  expect(await git('rev-list', '--merges', `main..${delivery.branch}`)).toBe('')
  expect((await ops(delivery.id)).map(o => [o.kind, o.state])).toEqual([['rebase', 'succeeded'], ['integrate', 'succeeded']])
  expect([...t.github.pulls.values()].filter(pr => pr.head.startsWith('task-'))).toEqual([])
  expect(await needsYou(delivery.id)).toEqual([])
  await capture('sync-at-integration.json', { scenario: 'Target advanced, then a task integrated. No API call was made to start the rebase.', targetCommitThatLanded: landed, deliveryLog: (await git('log', '--oneline', '--format=%h %s', `${landed}~1..${delivery.branch}`)).split('\n'), operations: await journal(delivery.id), taskStatus: (await taskRow(task.id)).status, taskPrs: 0, inboxNeedsYou: await needsYou(delivery.id) })
})

it('synchronizes when the target renamed a file the task edited', async () => {
  const delivery = await createDelivery()
  const lines = 'one\ntwo\nthree\nfour\nfive\nsix\n'
  const file = `renamed-${nextBranch()}`
  await commitOn('main', `${file}.txt`, lines)
  await git('branch', '--force', delivery.branch, 'main')
  const head = await commitOn(delivery.branch, `${file}.txt`, `${lines}delivery\n`)
  await git('mv', `${file}.txt`, `${file}-moved.txt`)
  await git('commit', '--quiet', '-m', 'Rename it')
  const task = await approved(delivery, `${file}-task.txt`)
  await tick()

  const rebased = await git('rev-parse', delivery.branch)
  expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  expect(await git('show', `${rebased}:${file}-moved.txt`)).toContain('delivery')
  expect((await deliveryApi(delivery.id)).sync).toBeNull()
  await capture('target-renamed-delivery-file.json', { scenario: 'The task edited a file and the target renamed it. One merge pass later:', deliveryHeadBefore: head, deliveryHeadAfter: rebased, renamedFileOnDelivery: await git('show', `${rebased}:${file}-moved.txt`), taskStatus: 'merged', operations: await journal(delivery.id), inboxNeedsYou: await needsYou(delivery.id) })
})

it('rebases before review, and keeps approval over a clean rebase before merge', async () => {
  const delivery = await createDelivery({ prNumber: null })
  const task = await t.createTask(project.slug, { parentId: delivery.id })
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, task.id))
  await commitOn('main', 'before-review.txt', 'x\n')

  await t.orchestrator.scheduler.schedule() // held: behind its target
  expect((await reload(delivery.id)).reviewState).toBeNull()
  await tick()
  await t.orchestrator.scheduler.schedule()
  const review = (await runner.next('run.assign', m => m.job.parentId === delivery.id)).job
  expect(review.headSha).toBe(await git('rev-parse', delivery.branch))
  expect(await isAncestor('main', review.headSha!)).toBe(true)
  expect(await runner.call(review.runId, review.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'Fits' })).toMatchObject({ ok: true })

  // Target moves while the human reads: the head follows and approval stands
  await commitOn('main', 'before-merge.txt', 'x\n')
  await t.mergePass()
  const head = await git('rev-parse', delivery.branch)
  expect(head).not.toBe(review.headSha)
  expect(await reload(delivery.id)).toMatchObject({ reviewState: 'human_review', prHeadSha: head })
  await t.orchestrator.scheduler.schedule()
  expect(await reload(delivery.id)).toMatchObject({ reviewState: 'human_review', prHeadSha: head })
  expect(await needsYou(delivery.id)).toHaveLength(1)
  expect(await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))).toHaveLength(1)

  expect((await t.request('POST', `/api/deliveries/${delivery.id}/review`, { action: 'approve', headSha: head })).status).toBe(200)
  await commitOn('main', 'just-before-merge.txt', 'x\n')
  await t.mergePass()
  await t.mergePass()
  const final = await reload(delivery.id)
  expect(final.reviewState).toBe('merged')
  expect(t.github.calls.filter(c => c.method === 'updateBranch')).toEqual([])
})

it('keeps task integration off the task\'s branch while a fix holds the lock', async () => {
  const delivery = await humanApproved(await conflicted())
  await tick()
  const task = await approved(delivery, 'late.txt')
  await tick()
  await tick()
  expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
  expect((await ops(delivery.id)).map(o => o.kind)).toEqual(['rebase'])
  // The database refuses a second writer whichever kind it is
  const [submission] = await t.db.select().from(schema.taskSubmissions).where(eq(schema.taskSubmissions.taskId, task.id))
  const refused = await t.db.insert(schema.taskIntegrationOperations).values({ submissionId: submission!.id, parentId: delivery.id, kind: 'integrate', expectedTargetSha: delivery.head, leaseEpoch: 9 }).then(() => null, (error: Error) => error.cause instanceof Error ? error.cause.message : error.message)
  expect(refused).not.toBeNull()
  await capture('writer-lock.json', { scenario: 'A conflict fix holds the lock; a task reaches Ready to merge; two passes run; then a second operation is inserted directly.', taskStatusAfterTwoPasses: (await taskRow(task.id)).status, deliveryBranchHeadUnchanged: await git('rev-parse', delivery.branch) === delivery.head, operations: await journal(delivery.id), directInsertRefusedBy: refused })
})

it('never pushes over a write that beat the rebase to the branch', async () => {
  const delivery = await createDelivery()
  await commitOn('main', `x-${nextBranch()}.txt`, 'x\n')
  await approved(delivery, 'a.txt')
  setFaults(async (job, real) => {
    if (job.kind === 'delivery_rebase_push') {
      setFaults(null)
      await commitOn(delivery.branch, 'sneaked.txt', 'x\n')
    }
    return real()
  })
  await tick()
  await tick()
  expect((await git('ls-tree', '--name-only', delivery.branch)).split('\n')).toContain('sneaked.txt')
  expect((await ops(delivery.id))[0]).toMatchObject({ kind: 'rebase', state: 'failed', error: 'The task\'s branch moved' })
  await capture('compare-and-swap.json', { scenario: 'A commit reached the task\'s branch just before the rebase push.', racedCommitKept: (await git('ls-tree', '--name-only', delivery.branch)).includes('sneaked.txt'), operations: await journal(delivery.id) })
  expect(await isAncestor('main', await git('rev-parse', delivery.branch))).toBe(true)
})
