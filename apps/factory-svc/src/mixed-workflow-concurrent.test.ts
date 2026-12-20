import { expect, it } from 'vitest'
import { approveDelivery, capture, commitOn, connectRunner, createDelivery, deliver, deliveryRow, git, integrationReview, isAncestor, journal, log, merged, mergePasses, passes, setFaults, taskRow, tick, trailers, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

it('keeps simultaneous integrations on two tasks with subtasks whole while the target advances under them', async () => {
  await connectRunner()
  const first = await createDelivery('First')
  const second = await createDelivery('Second')
  const tasks = [
    await deliver(first.id, 'first-a.txt'), await deliver(second.id, 'second-a.txt'),
    await deliver(first.id, 'first-b.txt'), await deliver(second.id, 'second-b.txt')
  ]
  const live = new Map<string, number>()
  let most = 0
  let advanced = 0
  let target = Promise.resolve()
  const landed: string[] = []
  setFaults(async (job, real) => {
    const branch = 'targetBranch' in job && job.kind.startsWith('integration') ? job.targetBranch : 'deliveryBranch' in job ? job.deliveryBranch : null
    if (!branch) return real()
    live.set(branch, (live.get(branch) ?? 0) + 1)
    most = Math.max(most, live.get(branch)!)
    try {
      // The target moves under the first jobs of the run
      if (advanced < 2) {
        const file = `target-${++advanced}.txt`
        target = target.then(async () => void landed.push(await commitOn('main', file, 'target\n')))
        await target
      }
      return await real()
    } finally {
      live.set(branch, live.get(branch)! - 1)
    }
  })
  await Promise.all([tick(), tick(), tick()])
  await passes(3)

  expect(most).toBe(1)
  for (const task of tasks) expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  for (const { delivery, own, other } of [{ delivery: first, own: tasks.filter((_, n) => n % 2 === 0), other: 'second-a.txt' }, { delivery: second, own: tasks.filter((_, n) => n % 2 === 1), other: 'first-a.txt' }]) {
    const branch = (await deliveryRow(delivery.id)).branch!
    for (const task of own) expect(await trailers(branch, task.submissionId)).toHaveLength(1)
    expect(await git('rev-list', '--merges', `main..${branch}`)).toBe('')
    expect((await git('ls-tree', '--name-only', branch)).split('\n')).not.toContain(other)
  }

  // Each is brought up to the target before its review, and lands on its own
  for (const delivery of [first, second]) {
    await tick()
    await integrationReview(delivery.id)
    await tick()
    const { prHeadSha } = await deliveryRow(delivery.id)
    expect((await approveDelivery(delivery.id, prHeadSha!)).status).toBe(200)
    await mergePasses(2)
    expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
  }
  for (const sha of landed) expect(await isAncestor(sha, 'main')).toBe(true)
  expect((await git('ls-tree', '--name-only', 'main')).split('\n')).toEqual(expect.arrayContaining(['first-a.txt', 'first-b.txt', 'second-a.txt', 'second-b.txt', 'target-1.txt', 'target-2.txt']))
  expect(merged).toHaveLength(2)
  await capture('simultaneous-deliveries.json', { scenario: 'Three concurrent passes over two tasks with subtasks with four approved tasks, with the target moving under the jobs.', mostConcurrentWritersOnOneDeliveryBranch: most, journals: { first: await journal(first.id), second: await journal(second.id) }, commitsOnTarget: await log('main') })
})
