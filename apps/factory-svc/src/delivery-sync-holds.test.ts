import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { approved, capture, commitOn, conflicted, createDelivery, deliveryApi, git, humanApproved, isAncestor, journal, needsYou, nextBranch, ops, project, setFaults, t, taskRow, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// What a pause, the kill switch, a held lock and failing infrastructure do to a rebase

it('writes nothing while paused or stopped, and resumes afterwards', async () => {
  const delivery = await createDelivery()
  await commitOn('main', `x-${nextBranch()}.txt`, 'x\n')
  await approved(delivery, 'a.txt')
  await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  await tick()
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
  expect(await ops(delivery.id)).toEqual([])
  await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))

  // The kill switch lands between building the candidate and pushing it
  setFaults(async (job, real) => {
    if (job.kind === 'delivery_rebase_prepare') {
      t.orchestrator.gate.stopped = true
    }
    return real()
  })
  await tick().catch(() => null)
  await t.orchestrator.mergePass()
  const sent: string[] = []
  setFaults(async (job, real) => {
    sent.push(job.kind)
    return real()
  })
  // The pass that was running saw `stopped` before it pushed
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
  expect((await ops(delivery.id))[0]).toMatchObject({ state: 'running' })
  t.orchestrator.gate.stopped = false
  await tick()
  expect(sent).toContain('delivery_rebase_push')
  await capture('pause-and-stop.json', { paused: { operationsStarted: 0, deliveryBranchMoved: false }, killSwitchBetweenPrepareAndPush: { operationState: 'running', deliveryBranchMoved: false }, afterResume: { jobsSent: sent, deliveryBranchMoved: true } })
  expect(await isAncestor('main', await git('rev-parse', delivery.branch))).toBe(true)
})

it('holds a candidate when the project is paused while it was being prepared', async () => {
  const delivery = await createDelivery()
  await commitOn('main', `x-${nextBranch()}.txt`, 'x\n')
  await approved(delivery, 'a.txt')
  setFaults(async (job, real) => {
    if (job.kind === 'delivery_rebase_prepare') await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    return real()
  })
  const sent: string[] = []
  await tick()
  setFaults(async (job, real) => {
    sent.push(job.kind)
    return real()
  })
  await tick()
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
  expect(sent).toEqual([])
  const held = await journal(delivery.id)
  expect(held[0]).toMatchObject({ state: 'running', result: expect.any(String) })

  await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
  await tick()
  expect(sent).toContain('delivery_rebase_push')
  expect(await isAncestor('main', await git('rev-parse', delivery.branch))).toBe(true)
  await capture('pause-during-prepare.json', { scenario: 'The project is paused while the runner prepares a clean candidate.', whilePaused: { operation: held[0], jobsSent: [], deliveryBranchMoved: false }, afterUnpause: { jobsSent: sent, deliveryBranchMoved: true } })
})

it('starts no fix when paused or stopped during the prepare that found the conflict', async () => {
  const delivery = await humanApproved(await conflicted())
  for (const stop of [
    () => t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id)),
    async () => {
      t.orchestrator.gate.stopped = true
    }
  ]) {
    setFaults(async (job, real) => {
      if (job.kind === 'delivery_rebase_prepare') await stop()
      return real()
    })
    await tick()
    expect((await ops(delivery.id)).map(o => [o.state, o.fix])).toEqual([['pending', null]])
    expect(await git('branch', '--list', 'corral/delivery-rebase/*')).not.toContain((await ops(delivery.id))[0]!.id)
    setFaults(null)
    await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
    t.orchestrator.gate.stopped = false
  }
  await tick()
  expect((await ops(delivery.id))).toHaveLength(1)
  expect((await ops(delivery.id))[0]!.fix).toBe('conflict')
})

it('holds a human-approved task PR while a rebase has the lock, then merges it', async () => {
  t.github.mergeResult = { merged: true, sha: 'merge-sha', message: 'merged' }
  const delivery = await humanApproved(await conflicted())
  await tick()
  const branch = `task-pr-${nextBranch()}`
  await git('branch', branch, delivery.branch)
  const head = await commitOn(branch, `${branch}.txt`, 'x\n')
  const pr = await t.github.openPullRequest(TEST_REPOSITORY, { head: branch, base: delivery.branch, title: 'Task PR', body: '' })
  const task = await t.createTask(project.slug, { parentId: delivery.id, humanReview: true })
  await t.db.delete(schema.acceptanceCriteria).where(eq(schema.acceptanceCriteria.taskId, task.id))
  await t.db.update(schema.tasks).set({ status: 'human_review', branch, headSha: head, prNumber: pr.number, prUrl: pr.url }).where(eq(schema.tasks.id, task.id))
  const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'reviewer')).limit(1)
  const [run] = await t.db.insert(schema.runs).values({ projectId: project.id, taskId: task.id, agentId: agent!.id, role: 'reviewer', state: 'completed', outcome: 'approved', endedAt: new Date() }).returning()
  await t.db.insert(schema.reviews).values({ taskId: task.id, runId: run!.id, round: 0, headSha: head, verdict: 'approved', summary: 'Good', criteria: [], author: t.actor })
  const merges = () => t.github.calls.filter(c => c.method === 'merge' && c.args[1] === pr.number)

  await t.orchestrator.merges.humanApprove(task.id, t.actor)
  expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
  // The merge attempt approval starts in the background is done
  await expect.poll(() => t.orchestrator.merges.inFlight).toBe(0)
  await tick()
  expect(merges()).toEqual([])
  expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
  await capture('task-pr-held.json', { scenario: 'A human approves a task PR into the task\'s branch while a conflict fix holds the lock.', githubMergeCalls: merges().length, taskStatus: 'ready_to_merge', operations: await journal(delivery.id) })

  // GitHub refuses it: recording a merge isn't what this is about, and it reads
  // outside its transaction, which PGlite's one connection can't do
  t.github.mergeResult = { merged: false, sha: null, message: 'Not now' }
  await t.db.update(schema.taskIntegrationOperations).set({ state: 'failed', error: 'Done with' }).where(eq(schema.taskIntegrationOperations.parentId, delivery.id))
  await tick()
  expect(merges()).toHaveLength(1)
})

it('bounds infrastructure failures, then shows a recoverable failure and asks the human for no approval', async () => {
  const delivery = await createDelivery()
  await commitOn('main', `x-${nextBranch()}.txt`, 'x\n')
  await approved(delivery, 'a.txt')
  setFaults(async (job, real) => {
    if (job.kind === 'delivery_rebase_prepare') throw new Error('network down')
    return real()
  })
  for (let n = 0; n < 8; n++) {
    await tick()
    t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000)
  }
  const failed = (await ops(delivery.id)).filter(o => o.kind === 'rebase')
  expect(failed).toHaveLength(3)
  expect((await deliveryApi(delivery.id)).sync).toMatchObject({ state: 'failed', error: expect.stringContaining('network down') })
  // Exhausted recovery is the human's to see (D11)
  expect(await needsYou(delivery.id)).toMatchObject([{ type: 'delivery_conflict', stopped: { error: expect.stringContaining('network down'), fix: null } }])
  const stopped = { deliverySync: (await deliveryApi(delivery.id)).sync, inboxNeedsYou: await needsYou(delivery.id), operationsAfterEightPasses: await journal(delivery.id) }

  setFaults(null)
  const retried = await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)
  expect(retried.status).toBe(200)
  await capture('exhausted-retries.json', { stopped, retryResponse: { status: retried.status, body: await retried.json() } })
  await tick()
  expect(await isAncestor('main', await git('rev-parse', delivery.branch))).toBe(true)
  expect((await deliveryApi(delivery.id)).sync).toBeNull()
  expect((await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)).status).toBe(409)
})
