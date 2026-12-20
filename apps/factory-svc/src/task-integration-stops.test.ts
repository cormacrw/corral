import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { FakeRunner } from './fake-runner.ts'
import { approved, createDelivery, git, integrator, ops, project, reconnect, row, serve, setFaults, t, tick, trailers, useTaskIntegration, type Job } from './task-integration-fixture.ts'

// Integration while the kill switch or update hold is on (see task-integration.test.ts)

useTaskIntegration()

describe('while the kill switch or update hold is on', () => {
  let jobs: string[] = []
  const pushes = () => jobs.filter(kind => kind === 'integration_push').length
  const stop = (on: boolean) => {
    t.orchestrator.gate.stopped = on
  }
  const record = (stopAfter?: Job['kind']) => {
    setFaults(async (job, real) => {
      jobs.push(job.kind)
      const result = await real()
      if (job.kind === stopAfter) stop(true)
      return result
    })
  }
  // `during` runs as the checks of this commit are read
  const onChecks = (candidate: string, during: () => void) => {
    const read = t.github.checks.bind(t.github)
    vi.spyOn(t.github, 'checks').mockImplementation(async (repository, sha) => {
      if (sha === candidate) during()
      return read(repository, sha)
    })
  }
  beforeEach(() => {
    jobs = []
    record()
  })
  afterEach(() => {
    stop(false)
    vi.restoreAllMocks()
  })

  // The candidate's runner stops taking new work while the candidate waits.
  // Another runner is online, so integration carries on.
  it.for(['paused', 'draining'] as const)('pushes a built candidate from its runner after that runner is %s', async (state) => {
    const delivery = await createDelivery()
    const task = await approved(delivery, 'a.txt')
    const other = await FakeRunner.connect(t.server!.url, [], 'other')
    const onOther: string[] = []
    serve(other, () => async (job, real) => {
      onOther.push(job.kind)
      return real()
    })
    try {
      record('integration_prepare')
      await tick()
      await tick()
      const [held] = await ops(delivery.id)
      expect(held).toMatchObject({ state: 'running', runnerId: 'r1', resultHeadSha: expect.any(String) })
      if (state === 'paused') await t.request('POST', '/api/stable/machines/r1/pause')
      else t.runner.drain('r1')
      expect(t.runner.jobRunner()).toBe('other')
      if (state === 'paused') expect(t.runner.send({ type: 'job.request', jobId: 'new-work', job: { kind: 'integration_prepare', repository: TEST_REPOSITORY, targetBranch: delivery.branch, expectedTargetSha: delivery.base, submissionId: task.submissionId, headSha: task.head, baseSha: delivery.base, message: 'Work', committedAt: new Date().toISOString(), candidateRef: null } }, 'r1')).toBe(false)

      stop(false)
      await tick()
      expect(pushes()).toBe(1)
      expect(onOther).not.toContain('integration_prepare')
      expect(onOther).not.toContain('integration_push')
      expect(await ops(delivery.id)).toMatchObject([{ id: held!.id, state: 'succeeded', resultHeadSha: held!.resultHeadSha }])
      expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: held!.resultHeadSha })
      expect(await git('rev-parse', delivery.branch)).toBe(held!.resultHeadSha)
    } finally {
      other.close()
      if (state === 'paused') await t.request('POST', '/api/stable/machines/r1/resume')
      else await reconnect()
    }
  })

  it('holds a candidate that finished preparing as the stop began, then pushes that same candidate', async () => {
    const delivery = await createDelivery()
    const task = await approved(delivery, 'a.txt')
    record('integration_prepare')
    await tick()
    await tick()
    expect(pushes()).toBe(0)
    expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
    expect(await row(task)).toMatchObject({ status: 'ready_to_merge', mergedAt: null })
    const [held] = await ops(delivery.id)
    expect(held).toMatchObject({ state: 'running', error: null, resultHeadSha: expect.any(String) })

    stop(false)
    await tick()
    expect(pushes()).toBe(1)
    expect(await ops(delivery.id)).toMatchObject([{ id: held!.id, state: 'succeeded', resultHeadSha: held!.resultHeadSha }])
    expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: held!.resultHeadSha })
    expect(await git('rev-parse', delivery.branch)).toBe(held!.resultHeadSha)
    expect(await trailers(delivery.branch, task.submissionId)).toHaveLength(1)
  })

  it('holds a candidate whose checks passed as the stop began, then pushes it', async () => {
    await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
    const delivery = await createDelivery()
    const task = await approved(delivery, 'a.txt')
    await tick()
    const [op] = await ops(delivery.id)
    t.github.setChecks(op!.resultHeadSha!, [{ name: 'ci', conclusion: 'pending', url: null }])
    await tick()

    t.github.setChecks(op!.resultHeadSha!, [{ name: 'ci', conclusion: 'success', url: null }])
    onChecks(op!.resultHeadSha!, () => stop(true))
    await tick()
    expect(pushes()).toBe(0)
    expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
    expect(await ops(delivery.id)).toMatchObject([{ id: op!.id, state: 'running' }])

    vi.restoreAllMocks()
    stop(false)
    await tick()
    expect(pushes()).toBe(1)
    expect(await ops(delivery.id)).toMatchObject([{ id: op!.id, state: 'succeeded' }])
    expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: op!.resultHeadSha })
  })

  it('waits for the stop to end before acting on a failure read during it', async () => {
    await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
    const delivery = await createDelivery()
    const task = await approved(delivery, 'a.txt')
    await tick()
    const [op] = await ops(delivery.id)
    t.github.setChecks(op!.resultHeadSha!, [{ name: 'ci', conclusion: 'failure', url: null }])
    onChecks(op!.resultHeadSha!, () => stop(true))
    await tick()
    expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
    expect(await ops(delivery.id)).toMatchObject([{ id: op!.id, state: 'running' }])

    vi.restoreAllMocks()
    stop(false)
    await tick()
    expect(await row(task)).toMatchObject({ status: 'in_progress' })
  })

  it('puts an operation back when the stop begins as its push is journaled', async () => {
    await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
    const delivery = await createDelivery()
    const task = await approved(delivery, 'a.txt')
    await tick()
    const [waiting] = await ops(delivery.id)
    t.github.setChecks(waiting!.resultHeadSha!, [{ name: 'ci', conclusion: 'success', url: null }])
    // Off for the look straight after the checks, on for the last one before the push
    let read = false
    let looks = 0
    onChecks(waiting!.resultHeadSha!, () => {
      read = true
    })
    const separate = integrator(undefined, {
      get halted() {
        return read && ++looks > 1
      }
    })
    await separate.tick()
    expect(pushes()).toBe(0)
    expect(await git('rev-parse', delivery.branch)).toBe(delivery.base)
    // Back as it was: not a push of unknown result, and its checks keep their age
    expect(await ops(delivery.id)).toMatchObject([{ id: waiting!.id, state: 'running', updatedAt: waiting!.updatedAt }])

    vi.restoreAllMocks()
    await tick()
    expect(await row(task)).toMatchObject({ status: 'merged', mergeCommitSha: waiting!.resultHeadSha })
    expect(await ops(delivery.id)).toHaveLength(1)
  })
})
