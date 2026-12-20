import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { approvalEvents, approved, capture, closePr, commitOn, createDelivery, finished, git, history, humanApproved, isAncestor, journal, nextBranch, ops, project, reload, t, taskRow, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// Approval across rebases (COR-291), and when the pass reads GitHub

it('keeps the human approval over a clean rebase and waits for checks on the new head', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  try {
    const delivery = await humanApproved(await createDelivery())
    const task = await t.createTask(project.slug, { parentId: delivery.id })
    await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, task.id))
    t.github.setChecks(delivery.head, [{ name: 'ci', conclusion: 'success', url: null }])
    const onto = await commitOn('main', `moved-${nextBranch()}.txt`, 'x\n')

    await tick()
    const head = await git('rev-parse', delivery.branch)
    expect(head).not.toBe(delivery.head)
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'ready_to_merge', prHeadSha: head, approvedHeadSha: delivery.head, approvedBaseSha: onto })
    await t.mergePass()
    await t.orchestrator.scheduler.schedule()
    expect((await reload(delivery.id)).reviewState).toBe('ready_to_merge') // No checks on the new head yet, and no new review
    expect(t.github.calls.filter(c => c.method === 'merge' && c.args[3] === head)).toEqual([])
    t.github.setChecks(head, [{ name: 'ci', conclusion: 'success', url: null }])
    await t.mergePass()
    expect(t.github.calls.filter(c => c.method === 'merge' && c.args[3] === head)).not.toEqual([])
    const [retained] = await approvalEvents(delivery.id)
    expect(retained).toMatchObject({ event: 'approval_retained', detail: { approvedHeadSha: delivery.head, from: delivery.head, to: head, ontoSha: onto } })
    await capture('clean-rebase.json', { scenario: 'A human-approved task is rebased cleanly, then waits for ci on the new head.', approvedCommit: delivery.head, rebasedCommit: head, stateBeforeChecks: 'ready_to_merge, no merge call', stateAfterChecks: 'merge requested for the new head', history: await history(delivery.id) })
  } finally {
    await t.db.update(schema.projects).set({ requiredChecks: [] }).where(eq(schema.projects.id, project.id))
  }
})

it('never lets an external head inherit approval', async () => {
  // Pushed over an approved head, on top of the target so only the head differs
  const delivery = await humanApproved(await createDelivery())
  const task = await t.createTask(project.slug, { parentId: delivery.id })
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, task.id))
  const outside = await commitOn(delivery.branch, `outside-${nextBranch()}.txt`, 'x\n')
  await t.mergePass()
  expect(await reload(delivery.id)).toMatchObject({ reviewState: 'in_review', prHeadSha: outside, approvedHeadSha: null })
  expect((await approvalEvents(delivery.id))[0]).toMatchObject({ event: 'approval_invalidated', detail: { approvedHeadSha: delivery.head, from: delivery.head, to: outside, operationId: null } })
  await capture('external-head.json', { scenario: 'A commit pushed straight to the approved task\'s branch.', approvedCommit: delivery.head, externalCommit: outside, delivery: { reviewState: 'in_review', approvedHeadSha: null }, history: await approvalEvents(delivery.id) })

  // Rebased from the external head before anything noticed it
  const second = await humanApproved(await createDelivery())
  const secondTask = await t.createTask(project.slug, { parentId: second.id })
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, secondTask.id))
  await commitOn(second.branch, `outside-${nextBranch()}.txt`, 'x\n')
  await commitOn('main', `moved-${nextBranch()}.txt`, 'x\n')
  await tick()
  const rebased = await git('rev-parse', second.branch)
  expect((await ops(second.id))[0]).toMatchObject({ state: 'succeeded', resultHeadSha: rebased })
  expect(await reload(second.id)).toMatchObject({ reviewState: 'open', prHeadSha: second.head, approvedHeadSha: null })
  expect((await approvalEvents(second.id))[0]).toMatchObject({ event: 'approval_invalidated', detail: { to: rebased } })
})

it('leaves the branch of a closed task\'s PR alone, and rebases once it is reopened', async () => {
  const delivery = await finished(await humanApproved(await createDelivery()))
  await closePr(delivery, 'closed')
  await t.mergePass()
  expect(await reload(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })

  const onto = await commitOn('main', `moved-${nextBranch()}.txt`, 'x\n')
  for (let n = 0; n < 3; n++) {
    await t.mergePass()
    await t.orchestrator.scheduler.schedule()
  }
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
  expect(await ops(delivery.id)).toEqual([])
  expect((await reload(delivery.id)).reviewState).toBe('open')
  await capture('closed-pr.json', { scenario: 'A human closes the task\'s PR without merging, then the target moves. Three merge passes later:', pr: 'closed', deliveryBranchMoved: false, operations: await journal(delivery.id) })

  // Reconcile's closedPoll sees the reopen and the synchronizer brings it up to date
  await closePr(delivery, 'open')
  await t.mergePass()
  const head = await git('rev-parse', delivery.branch)
  expect(await isAncestor(onto, head)).toBe(true)
  expect((await ops(delivery.id)).map(o => [o.kind, o.state])).toEqual([['rebase', 'succeeded']])
  t.clock.now = new Date(t.clock.now.getTime() + 121_000)
  await t.orchestrator.scheduler.schedule()
  expect(await reload(delivery.id)).toMatchObject({ reviewState: 'in_review', prHeadSha: head })
  await capture('closed-pr-reopened.json', { scenario: 'The same PR is reopened.', deliveryHeadBefore: delivery.head, deliveryHeadAfter: head, operations: await journal(delivery.id), reviewState: 'in_review' })
})

it('starts no rebase when the merge pass has not seen the close yet', async () => {
  const delivery = await finished(await humanApproved(await createDelivery()))
  await closePr(delivery, 'closed')
  await commitOn('main', `moved-${nextBranch()}.txt`, 'x\n')
  await tick()
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
  expect(await ops(delivery.id)).toEqual([])
})

it('reads GitHub on a backoff for a task with subtasks idling at a checkpoint, however often the pass runs', async () => {
  const delivery = await finished(await createDelivery())
  await t.db.update(schema.deliveries).set({ reviewState: 'human_review', prHeadSha: delivery.head }).where(eq(schema.deliveries.id, delivery.id))
  const heads = vi.spyOn(t.github, 'branchHead')
  const behind = vi.spyOn(t.github, 'behindBy')
  onTestFinished(() => {
    heads.mockRestore()
    behind.mockRestore()
  })
  // Ten minutes of 15 second ticks: looks at 0, 30, 90, 210, 330, 450 and 570s
  for (let n = 0; n < 40; n++) {
    await tick()
    t.clock.now = new Date(t.clock.now.getTime() + 15_000)
  }
  expect(heads).toHaveBeenCalledTimes(14)
  expect(behind).toHaveBeenCalledTimes(7)
  await capture('idle-reads.json', { scenario: 'One task parked in Human review, up to date, for 40 ticks 15 seconds apart.', githubReads: heads.mock.calls.length + behind.mock.calls.length, withoutBackoff: 120 })
})

it('does not make a task wait for the backoff: its checkpoint reads at once', async () => {
  const delivery = await finished(await createDelivery())
  await tick()
  const landed = await commitOn('main', `moved-${nextBranch()}.txt`, 'x\n')
  await tick()
  expect(await ops(delivery.id)).toEqual([])

  const task = await approved(delivery, 'late.txt')
  await tick()
  expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  expect(await isAncestor(landed, await git('rev-parse', delivery.branch))).toBe(true)
  expect((await ops(delivery.id)).map(o => o.kind)).toEqual(['rebase', 'integrate'])
})

it('looks again soon after a target move once the wait is over', async () => {
  const delivery = await finished(await createDelivery())
  await tick()
  const landed = await commitOn('main', `moved-${nextBranch()}.txt`, 'x\n')
  t.clock.now = new Date(t.clock.now.getTime() + 31_000)
  await tick()
  expect(await isAncestor(landed, await git('rev-parse', delivery.branch))).toBe(true)
})
