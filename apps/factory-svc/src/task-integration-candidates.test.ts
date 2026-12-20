import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished } from 'vitest'
import { approved, createDelivery, git, ops, project, row, t, tick, useTaskIntegration } from './task-integration-fixture.ts'

// Building an integration candidate and its required checks (see task-integration.test.ts)

useTaskIntegration()

it('checks the exact candidate on CI: a failure sends the task back and the branch never moves', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const [op] = await ops(delivery.id)
  expect(op).toMatchObject({ state: 'running' })
  const candidate = op!.resultHeadSha!
  expect(await git('rev-parse', `corral/candidates/${op!.id}`)).toBe(candidate)
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)

  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'pending', url: null }])
  await tick()
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'failure', url: 'https://ci/1' }])
  await tick()
  expect(await row(task)).toMatchObject({ status: 'in_progress', rebaseOnly: false, mergedAt: null })
  expect((await ops(delivery.id))[0]).toMatchObject({ state: 'failed' })
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
  await expect(git('rev-parse', '--verify', '--quiet', `refs/heads/corral/candidates/${op!.id}`)).rejects.toThrow()
})

it('reads a slow candidate\'s checks less often the longer they take', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const candidate = (await ops(delivery.id))[0]!.resultHeadSha!
  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'pending', url: null }])
  const reads = () => t.github.calls.filter(c => c.method === 'checks' && c.args[1] === candidate).length
  const before = reads()
  // Passes as often as the orchestrator ticks, with the clock barely moving
  for (let n = 0; n < 4; n++) await t.orchestrator.mergePass()
  expect(reads()).toBe(before)
  await tick()
  expect(reads()).toBe(before + 1)
  // Leaves nothing waiting for the next test
  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'success', url: null }])
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged' })
})

it('reruns a failed Actions job once on a candidate before sending the task back', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const candidate = (await ops(delivery.id))[0]!.resultHeadSha!
  const job = (id: number) => `https://github.com/acme/app/actions/runs/7/job/${id}`
  const reruns = () => t.github.calls.filter(c => c.method === 'rerunFailedJobs').length
  const before = reruns()
  t.github.rerunsJobs = true
  onTestFinished(() => {
    t.github.rerunsJobs = false
  })

  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'failure', url: job(1) }])
  await tick()
  expect(reruns()).toBe(before + 1)
  // GitHub still shows the old job until the rerun starts
  await tick()
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })

  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'failure', url: job(2) }])
  await tick()
  expect(reruns()).toBe(before + 1)
  expect(await row(task)).toMatchObject({ status: 'in_progress' })
})

it('integrates once CI passes the candidate', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const candidate = (await ops(delivery.id))[0]!.resultHeadSha!
  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'success', url: null }])
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: candidate })
  expect(await git('rev-parse', delivery.branch)).toBe(candidate)
})

it('needs no task PR when CI only runs on the task\'s PR, and leaves those checks to its merge', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['pr-only'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  await tick()
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  t.clock.now = new Date(t.clock.now.getTime() + 4 * 60_000)
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged', prNumber: null })
  expect(t.github.calls.some(c => c.method === 'openPullRequest' && JSON.stringify(c.args).includes(task.branch))).toBe(false)
  const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.taskId, task.id))
  expect(audit.some(e => e.action === 'integration.operation' && (e.detail as { event: string, error?: string }).event === 'checks_deferred' && (e.detail as { error?: string }).error === 'pr-only')).toBe(true)
})

it('waits the full time only once for a check that never runs on a candidate', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['pr-only'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const first = await approved(delivery, 'a.txt')
  await tick()
  t.clock.now = new Date(t.clock.now.getTime() + 4 * 60_000)
  await tick()
  expect(await row(first)).toMatchObject({ status: 'merged' })

  const second = await approved(delivery, 'b.txt')
  await tick()
  await tick()
  expect(await row(second)).toMatchObject({ status: 'merged' })
})

it('drops an operation whose task was sent back before the push', async () => {
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await tick()
  const candidate = (await ops(delivery.id))[0]!.resultHeadSha!
  await t.db.update(schema.tasks).set({ status: 'in_progress' }).where(eq(schema.tasks.id, task.id))
  t.github.setChecks(candidate, [{ name: 'ci', conclusion: 'success', url: null }])
  await tick()
  expect((await ops(delivery.id))[0]).toMatchObject({ state: 'failed', error: 'The task left Ready to merge' })
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
})

it('fails a task over later passes when its own submission can\'t be integrated', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  await t.db.update(schema.taskSubmissions).set({ baseSha: '1'.repeat(40) }).where(eq(schema.taskSubmissions.id, task.submissionId))
  await tick()
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  expect(await ops(delivery.id)).toMatchObject([{ state: 'failed', error: expect.stringContaining('Could not build a candidate') }])
  await tick()
  await tick()
  expect(await row(task)).toMatchObject({ status: 'failed' })
  expect((await row(task)).statusReason).toContain('Integration failed 3 times')
  expect((await row(task)).retryStop).toMatchObject({ capped: true })
  expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
})
