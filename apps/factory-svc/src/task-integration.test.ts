import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { exec } from '../../../apps/runner/src/stable/exec.ts'
import { inspectIntegration, prepareIntegration, pushIntegration } from '../../../apps/runner/src/factory/integration.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { claimNextTask } from './claim.ts'
import { publishDeliveryDependents } from './dependent-tasks.ts'
import { DeliverySynchronizer } from './delivery-sync.ts'
import { TaskIntegrator } from './task-integration.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { recordTaskSubmission } from './task-submissions.ts'
import { insertDeliveries } from './test-deliveries.ts'

// Real git processes, so these need more time than the default on a busy machine
vi.setConfig({ testTimeout: 30_000 })

// The real runner git code against a real origin, with the real server deciding.
// Only the WebSocket's far end is a test: `faults` lets a test intervene around a job.
type Job = Parameters<FakeRunner['onJob']>[0]

// An integrator of its own, as the orchestrator wires one
function integrator(settled: (taskId: string) => Promise<void> = async () => {}, gate: { readonly halted: boolean } = { halted: false }) {
  const deps = { db: t.db, events: t.bus, github: t.github, runner: t.runner, gate, now: () => new Date(), wake: () => {}, settled }
  return new TaskIntegrator({ ...deps, sync: new DeliverySynchronizer(deps) })
}
let faults: ((job: Job, real: () => Promise<unknown>) => Promise<unknown>) | null = null

let t: TestApp
let runner: FakeRunner
let dataDir: string
let origin: string
let project: Awaited<ReturnType<TestApp['createProject']>>
let branches = 0

async function git(...args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...args], { cwd: origin })
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

beforeAll(async () => {
  t = await createTestApp('pglite', { listen: true })
  dataDir = await createTestDataDir()
  origin = join(dirname(dataDir), 'origin')
  project = await t.createProject({ repository: TEST_REPOSITORY })
  t.github.branchHead = async (_, branch) => git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => null)
  t.github.deleteBranch = async (_, branch) => void await git('branch', '-D', branch)
  await reconnect()
})

// Answers integration jobs with the runner's real git code
function serve(peer: FakeRunner, intercept: () => typeof faults = () => null) {
  const fallback = peer.onJob
  peer.onJob = async (job) => {
    const real = async () => {
      switch (job.kind) {
        case 'integration_prepare': return prepareIntegration(dataDir, null, job)
        case 'integration_push': return pushIntegration(dataDir, job)
        case 'integration_inspect': return inspectIntegration(dataDir, job)
        default: return fallback(job)
      }
    }
    const fault = intercept()
    return (fault ? await fault(job, real) : await real()) as Awaited<ReturnType<FakeRunner['onJob']>>
  }
}

// A new runner process in the same place, which is what clears a drain
async function reconnect() {
  runner?.close()
  runner = await FakeRunner.connect(t.server!.url)
  serve(runner, () => faults)
}
afterAll(async () => {
  runner?.close()
  await t?.close()
})
afterEach(() => {
  vi.unstubAllEnvs()
})
beforeEach(async () => {
  // An agent running these tests has a push URL that always fails
  vi.stubEnv('GIT_CONFIG_COUNT', '0')
  faults = null
  await t.db.update(schema.projects).set({ requiredChecks: [] }).where(eq(schema.projects.id, project.id))
})

async function createDelivery() {
  const branch = `delivery-${++branches}`
  await git('branch', branch, 'main')
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, createdBy: t.actor, title: 'Feature', reviewMode: 'parent', branch }).returning()
  return { ...delivery!, branch, base: await git('rev-parse', branch) }
}

// A task in Ready to merge: reviewed and approved on its own branch, cut from `base`
async function approved(delivery: Awaited<ReturnType<typeof createDelivery>>, file: string, text = `${file}\n`, input = {}) {
  const branch = `task-${++branches}`
  await git('checkout', '--quiet', '-b', branch, delivery.base)
  await writeFile(join(origin, file), text)
  await git('add', '.')
  await git('commit', '--quiet', '-m', `Add ${file}`)
  const head = await git('rev-parse', 'HEAD')
  await git('checkout', '--quiet', 'main')
  const task = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false, ...input })
  await t.db.update(schema.tasks).set({ branch, integrationProtocol: 1 }).where(eq(schema.tasks.id, task.id))
  const submission = await recordTaskSubmission(t.db, { taskId: task.id, submittedHeadSha: head, baseSha: delivery.base })
  await t.db.update(schema.taskSubmissions).set({ agentApprovedHeadSha: head }).where(eq(schema.taskSubmissions.id, submission.id))
  await t.db.update(schema.tasks).set({ status: 'ready_to_merge', headSha: head }).where(eq(schema.tasks.id, task.id))
  return { ...task, head, branch, submissionId: submission.id }
}

const row = async (task: { id: string }) => (await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id)))[0]!
const submission = async (task: { submissionId: string }) => (await t.db.select().from(schema.taskSubmissions).where(eq(schema.taskSubmissions.id, task.submissionId)))[0]!
const ops = (parentId: string) => t.db.select().from(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, parentId)).orderBy(schema.taskIntegrationOperations.leaseEpoch)
const trailers = async (branch: string, id: string) => (await git('log', '--format=%H', '--fixed-strings', `--grep=Corral-Submission: ${id}`, branch)).split('\n').filter(Boolean)
// Each pass a poll apart, as the orchestrator's passes are once CI is slow
const tick = () => t.mergePass()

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
  faults = async (job, real) => {
    if (job.kind === 'integration_push' && job.targetBranch === delivery.branch && lies-- > 0) return { kind: 'integration_push', pushed: true, error: null }
    return real()
  }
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
  faults = async (job, real) => {
    if (job.kind === 'integration_push') {
      await real()
      throw new Error('Runner disconnected')
    }
    if (job.kind === 'integration_inspect') throw new Error('Runner disconnected')
    return real()
  }
  await tick()
  expect(await ops(delivery.id)).toMatchObject([{ state: 'reconciling' }])
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge', mergedAt: null })
  expect(await git('rev-list', '--count', `${delivery.base}..${delivery.branch}`)).toBe('1')

  faults = null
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
  faults = async (job, real) => {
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
  }
  await tick()
  const [first, second] = await ops(delivery.id)
  expect(first).toMatchObject({ state: 'failed', error: 'The task\'s branch moved', expectedTargetSha: delivery.base })
  expect(second).toMatchObject({ state: 'succeeded', expectedTargetSha: newer })
  expect(second!.leaseEpoch).toBeGreaterThan(first!.leaseEpoch)
  expect(await git('merge-base', '--is-ancestor', newer, delivery.branch).then(() => true)).toBe(true)
  expect((await git('ls-tree', '--name-only', delivery.branch)).split('\n')).toEqual(expect.arrayContaining(['a.txt', 'newer.txt']))
  expect(await row(task)).toMatchObject({ status: 'merged' })
})

it('sends a conflicted candidate to a rebase round: the branch stays put and dependents stay blocked', async () => {
  const delivery = await createDelivery()
  const a = await approved(delivery, 'same.txt', 'a\n')
  const b = await approved(delivery, 'same.txt', 'b\n')
  const dependent = await t.createTask(project.slug, { parentId: delivery.id, dependsOn: [b.number] })
  await t.request('POST', `/api/projects/${project.slug}/tasks/${dependent.number}/transitions`, { type: 'approve' })
  await tick()
  await tick()
  const head = await git('rev-parse', delivery.branch)
  expect(await row(a)).toMatchObject({ status: 'merged' })
  expect(await row(b)).toMatchObject({ status: 'in_progress', rebaseOnly: true, approvedHeadSha: b.head, mergedAt: null })
  expect(await submission(b)).toMatchObject({ integratedCommitSha: null })
  expect(await git('rev-list', '--count', `${delivery.base}..${delivery.branch}`)).toBe('1')
  expect(head).toBe((await row(a)).mergeCommitSha)
  const notes = await t.db.select().from(schema.comments).where(eq(schema.comments.taskId, b.id))
  expect(notes.at(-1)!.body).toContain('`same.txt`')
  const [developer] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer'))
  expect(await claimNextTask(t.db, developer!.id, t.clock.now, [dependent.id])).toBeNull()
})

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

it('rides out a runner outage: nothing is counted against the task and a later pass integrates it', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  faults = async (job, real) => {
    if ((job.kind === 'integration_prepare' || job.kind === 'integration_push') && job.targetBranch === delivery.branch) throw new Error('Could not resolve host: github.com')
    return real()
  }
  for (let pass = 1; pass <= 4; pass++) {
    await tick()
    expect(await ops(delivery.id)).toHaveLength(pass)
    expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  }
  faults = async (job, real) => {
    if (job.kind === 'integration_push' && job.targetBranch === delivery.branch) throw new Error('Runner disconnected')
    return real()
  }
  await tick()
  await tick()
  expect((await ops(delivery.id)).at(-1)).toMatchObject({ state: 'failed', error: expect.stringContaining('Runner disconnected') })
  expect(await row(task)).toMatchObject({ status: 'ready_to_merge' })
  faults = null
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged' })
  expect(await trailers(delivery.branch, task.submissionId)).toHaveLength(1)
})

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

describe('while the kill switch or update hold is on', () => {
  let jobs: string[] = []
  const pushes = () => jobs.filter(kind => kind === 'integration_push').length
  const stop = (on: boolean) => {
    t.orchestrator.gate.stopped = on
  }
  const record = (stopAfter?: Job['kind']) => {
    faults = async (job, real) => {
      jobs.push(job.kind)
      const result = await real()
      if (job.kind === stopAfter) stop(true)
      return result
    }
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
  faults = async (job, real) => {
    reads.push(job.kind)
    return real()
  }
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

it('reads operations from before D31 as what they were, by their old wording', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  for (const sha of ['a', 'b', 'c']) {
    await t.db.insert(schema.taskIntegrationOperations).values({ submissionId: task.submissionId, parentId: delivery.id, kind: 'integrate', state: 'failed', error: 'The delivery branch moved', expectedTargetSha: sha, leaseEpoch: 1 })
  }
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged' })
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

it('wakes same-delivery dependents on integration, and others only when the task reaches the target branch', async () => {
  const delivery = await createDelivery()
  const other = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  const approve = (n: number) => t.request('POST', `/api/projects/${project.slug}/tasks/${n}/transitions`, { type: 'approve' })
  const same = await t.createTask(project.slug, { parentId: delivery.id, dependsOn: [task.number] })
  const elsewhere = await t.createTask(project.slug, { parentId: other.id, dependsOn: [task.number] })
  const standalone = await t.createTask(project.slug, { dependsOn: [task.number] })
  for (const dependent of [same, elsewhere, standalone]) await approve(dependent.number)
  await t.db.update(schema.agents).set({ concurrency: 50, wakeIntervalSeconds: null })

  // Approval and a pending integration satisfy nothing
  await t.orchestrator.scheduler.schedule()
  expect(await row(same)).toMatchObject({ status: 'ready' })
  const seen = t.events.length
  await tick()
  await t.orchestrator.scheduler.schedule()
  expect(await row(task)).toMatchObject({ status: 'merged' })
  expect(t.events.slice(seen).some(e => e.type === 'task.updated' && e.task.id === same.id)).toBe(true)
  expect(await row(same)).toMatchObject({ status: 'in_progress' })
  expect(await row(elsewhere)).toMatchObject({ status: 'ready' })
  expect(await row(standalone)).toMatchObject({ status: 'ready' })

  await t.db.update(schema.deliveries).set({ reviewState: 'merged' }).where(eq(schema.deliveries.id, delivery.id))
  expect(await publishDeliveryDependents(t.db, t.bus, delivery.id)).toEqual(expect.arrayContaining([elsewhere.id, standalone.id]))
  await t.orchestrator.scheduler.schedule()
  expect(await row(elsewhere)).toMatchObject({ status: 'in_progress' })
  expect(await row(standalone)).toMatchObject({ status: 'in_progress' })
})
