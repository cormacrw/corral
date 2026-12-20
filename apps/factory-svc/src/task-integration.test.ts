import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareIntegration, pushIntegration } from '../../../apps/runner/src/factory/integration.ts'
import { TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { approved, createDelivery, dataDir, git, integrator, ops, origin, row, setFaults, submission, t, tick, trailers, useTaskIntegration } from './task-integration-fixture.ts'

// Integrating approved tasks onto the task's branch. Candidates and their checks
// are in task-integration-candidates.test.ts, pauses, stops and outages in
// task-integration-outages.test.ts

useTaskIntegration()

it('puts two concurrently approved tasks on the task\'s branch once each, neither overwriting the other', async () => {
  const delivery = await createDelivery()
  const [a, b] = [await approved(delivery, 'a.txt'), await approved(delivery, 'b.txt')]
  await Promise.all([tick(), tick()])
  await tick()

  expect(await row(a)).toMatchObject({ status: 'merged' })
  expect(await row(b)).toMatchObject({ status: 'merged' })
  expect(await git('rev-list', '--count', `${delivery.base}..${delivery.branch}`)).toBe('2')
  expect((await git('ls-tree', '--name-only', delivery.branch)).split('\n')).toEqual(expect.arrayContaining(['a.txt', 'b.txt']))
  for (const task of [a, b]) {
    const [commit] = await trailers(delivery.branch, task.submissionId)
    expect(await trailers(delivery.branch, task.submissionId)).toHaveLength(1)
    expect(await submission(task)).toMatchObject({ integratedCommitSha: commit, agentApprovedHeadSha: task.head })
    expect((await row(task)).mergeCommitSha).toBe(commit)
    expect(commit).not.toBe(task.head)
  }
  expect((await ops(delivery.id)).map(o => o.state)).toEqual(['succeeded', 'succeeded'])
  // The second was expected to land on the first
  const [first, second] = await ops(delivery.id)
  expect(second!.expectedTargetSha).toBe(first!.resultHeadSha)
})

it('allows only one active operation per task', async () => {
  const delivery = await createDelivery()
  const [a, b] = [await approved(delivery, 'a.txt'), await approved(delivery, 'b.txt')]
  const values = (id: string) => ({ submissionId: id, parentId: delivery.id, kind: 'integrate' as const, expectedTargetSha: delivery.base, leaseEpoch: 1 })
  await t.db.insert(schema.taskIntegrationOperations).values(values(a.submissionId))
  await expect(t.db.insert(schema.taskIntegrationOperations).values(values(b.submissionId))).rejects.toThrow()
  await t.db.delete(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, delivery.id))
  await t.db.update(schema.tasks).set({ status: 'blocked', statusReason: 'Done with' }).where(eq(schema.tasks.parentId, delivery.id))
})

it('stays in Ready to merge until a read of the remote shows the integrated commit', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  let lies = 1
  setFaults(async (job, real) => {
    if (job.kind === 'integration_push' && job.targetBranch === delivery.branch && lies-- > 0) return { kind: 'integration_push', pushed: true, error: null }
    return real()
  })
  await tick()
  // A runner claiming success changes nothing: the operation failed on the
  // remote's say-so, and only the retry's commit counts
  expect(await ops(delivery.id)).toMatchObject([{ state: 'failed', error: 'The push did not reach the task\'s branch' }])
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge', mergedAt: null })
  await tick()
  const [, second] = await ops(delivery.id)
  expect(second).toMatchObject({ state: 'succeeded' })
  expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: second!.resultHeadSha })
  expect(await git('rev-parse', delivery.branch)).toBe(second!.resultHeadSha)
})

it('recovers a restart after the push without a second commit', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  // The push lands, then the server goes away before it can read or record anything
  setFaults(async (job, real) => {
    if (job.kind === 'integration_push') {
      await real()
      throw new Error('Runner disconnected')
    }
    if (job.kind === 'integration_inspect') throw new Error('Runner disconnected')
    return real()
  })
  await tick()
  expect(await ops(delivery.id)).toMatchObject([{ state: 'reconciling' }])
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge', mergedAt: null })
  expect(await git('rev-list', '--count', `${delivery.base}..${delivery.branch}`)).toBe('1')

  setFaults(null)
  const settled: string[] = []
  const restarted = integrator(async id => void settled.push(id))
  await restarted.tick()
  const [op] = await ops(delivery.id)
  expect(op).toMatchObject({ state: 'succeeded', resultHeadSha: await git('rev-parse', delivery.branch) })
  expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: op!.resultHeadSha })
  expect(settled).toContain(task.id)
  expect(await git('rev-list', '--count', `${delivery.base}..${delivery.branch}`)).toBe('1')
})

it('recovers an operation whose answer was lost before it reached reconciling', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  // Crashed part-way: journaled as running, and a stale push landed behind it
  const [op] = await t.db.insert(schema.taskIntegrationOperations).values({ submissionId: task.submissionId, parentId: delivery.id, kind: 'integrate', state: 'running', runnerId: 'r1', expectedTargetSha: delivery.base, leaseEpoch: 1 }).returning()
  const prepared = await prepareIntegration(dataDir, null, { kind: 'integration_prepare', repository: TEST_REPOSITORY, targetBranch: delivery.branch, expectedTargetSha: delivery.base, submissionId: task.submissionId, headSha: task.head, baseSha: delivery.base, message: `Work\n\nCorral-Submission: ${task.submissionId}\n`, committedAt: new Date().toISOString(), candidateRef: null })
  await pushIntegration(dataDir, { kind: 'integration_push', repository: TEST_REPOSITORY, targetBranch: delivery.branch, expectedTargetSha: delivery.base, candidateSha: prepared.commitSha! })
  await tick()
  expect((await ops(delivery.id))[0]).toMatchObject({ id: op!.id, state: 'succeeded', resultHeadSha: prepared.commitSha })
  expect(await row(task)).toMatchObject({ status: 'merged' })
  expect(await trailers(delivery.branch, task.submissionId)).toHaveLength(1)
})

it('refreshes and retries when the task\'s branch moves between candidate and push', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  let newer = ''
  setFaults(async (job, real) => {
    if (job.kind === 'integration_push' && !newer) {
      await git('checkout', '--quiet', '-b', `newer-${delivery.id}`, delivery.branch)
      await writeFile(join(origin, 'newer.txt'), 'newer\n')
      await git('add', '.')
      await git('commit', '--quiet', '-m', 'Newer task work')
      newer = await git('rev-parse', 'HEAD')
      await git('checkout', '--quiet', 'main')
      await git('update-ref', `refs/heads/${delivery.branch}`, newer)
    }
    return real()
  })
  await tick()
  const [first, second] = await ops(delivery.id)
  expect(first).toMatchObject({ state: 'failed', error: 'The task\'s branch moved', expectedTargetSha: delivery.base })
  expect(second).toMatchObject({ state: 'succeeded', expectedTargetSha: newer })
  expect(second!.leaseEpoch).toBeGreaterThan(first!.leaseEpoch)
  expect(await git('merge-base', '--is-ancestor', newer, delivery.branch).then(() => true)).toBe(true)
  expect((await git('ls-tree', '--name-only', delivery.branch)).split('\n')).toEqual(expect.arrayContaining(['a.txt', 'newer.txt']))
  expect(await row(task)).toMatchObject({ status: 'merged' })
})
