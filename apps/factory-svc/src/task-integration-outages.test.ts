import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { approved, createDelivery, git, integrator, ops, project, row, setFaults, t, tick, trailers, useTaskIntegration } from './task-integration-fixture.ts'

// Integration while a project or task is paused, or the runner can't reach the
// remote (see task-integration.test.ts)

useTaskIntegration()

it('moves nothing while paused, and carries on from the same operation afterwards', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const [op] = await ops(delivery.id)
  t.github.setChecks(op!.resultHeadSha!, [{ name: 'ci', conclusion: 'pending', url: null }])
  await tick()

  await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  t.github.setChecks(op!.resultHeadSha!, [{ name: 'ci', conclusion: 'success', url: null }])
  await tick()
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  expect(await ops(delivery.id)).toMatchObject([{ id: op!.id, state: 'running' }])
  await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))

  await t.db.update(schema.tasks).set({ paused: true }).where(eq(schema.tasks.id, task.id))
  await tick()
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
  await t.db.update(schema.tasks).set({ paused: false }).where(eq(schema.tasks.id, task.id))

  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: op!.resultHeadSha })
  expect(await ops(delivery.id)).toHaveLength(1)
})

it('reads the remote once at most while paused, and still finds a moved branch on resuming', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const [op] = await ops(delivery.id)
  t.github.setChecks(op!.resultHeadSha!, [{ name: 'ci', conclusion: 'success', url: null }])
  await t.db.update(schema.tasks).set({ paused: true }).where(eq(schema.tasks.id, task.id))
  // As after a restart: nothing remembers why the operation is waiting
  const fresh = integrator()
  const reads: string[] = []
  setFaults(async (job, real) => {
    reads.push(job.kind)
    return real()
  })
  await fresh.tick()
  await fresh.tick()
  await fresh.tick()
  expect(reads).toEqual(['integration_inspect'])

  await git('update-ref', `refs/heads/${delivery.branch}`, await git('commit-tree', `${delivery.base}^{tree}`, '-p', delivery.base, '-m', 'Newer task work'))
  await t.db.update(schema.tasks).set({ paused: false }).where(eq(schema.tasks.id, task.id))
  await fresh.tick()
  expect((await ops(delivery.id))[0]).toMatchObject({ id: op!.id, state: 'failed', error: 'The task\'s branch moved' })
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  expect(await trailers(delivery.branch, task.submissionId)).toHaveLength(0)
})

it('leaves a pending operation alone while paused', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await t.db.insert(schema.taskIntegrationOperations).values({ submissionId: task.submissionId, parentId: delivery.id, kind: 'integrate', expectedTargetSha: delivery.base, leaseEpoch: 1 })
  await t.db.update(schema.tasks).set({ paused: true }).where(eq(schema.tasks.id, task.id))
  await tick()
  expect(await ops(delivery.id)).toMatchObject([{ state: 'pending', runnerId: null }])
  await t.db.update(schema.tasks).set({ paused: false }).where(eq(schema.tasks.id, task.id))
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged' })
})

it('rides out a runner outage: nothing is counted against the task and a later pass integrates it', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  setFaults(async (job, real) => {
    if ((job.kind === 'integration_prepare' || job.kind === 'integration_push') && job.targetBranch === delivery.branch) throw new Error('Could not resolve host: github.com')
    return real()
  })
  for (let pass = 1; pass <= 4; pass++) {
    await tick()
    expect(await ops(delivery.id)).toHaveLength(pass)
    expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  }
  setFaults(async (job, real) => {
    if (job.kind === 'integration_push' && job.targetBranch === delivery.branch) throw new Error('Runner disconnected')
    return real()
  })
  await tick()
  await tick()
  expect((await ops(delivery.id)).at(-1)).toMatchObject({ state: 'failed', error: expect.stringContaining('Runner disconnected') })
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  setFaults(null)
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged' })
  expect(await trailers(delivery.branch, task.submissionId)).toHaveLength(1)
})
