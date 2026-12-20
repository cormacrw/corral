import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { exec } from '../../../apps/runner/src/stable/exec.ts'
import { inspectIntegration, prepareIntegration, pushIntegration } from '../../../apps/runner/src/factory/integration.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { DeliverySynchronizer } from './delivery-sync.ts'
import { TaskIntegrator } from './task-integration.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { recordTaskSubmission } from './task-submissions.ts'
import { insertDeliveries } from './test-deliveries.ts'

// Shared by the task-integration*.test.ts files, which are one suite split so
// its parts run on different workers. Each file calls `useTaskIntegration()`
// once, and gets its own server, database and origin.

// The real runner git code against a real origin, with the real server deciding.
// Only the WebSocket's far end is a test: `faults` lets a test intervene around a job.
export type Job = Parameters<FakeRunner['onJob']>[0]
type Faults = ((job: Job, real: () => Promise<unknown>) => Promise<unknown>) | null

// An integrator of its own, as the orchestrator wires one
export function integrator(settled: (taskId: string) => Promise<void> = async () => {}, gate: { readonly halted: boolean } = { halted: false }) {
  const deps = { db: t.db, events: t.bus, github: t.github, runner: t.runner, gate, now: () => new Date(), wake: () => {}, settled }
  return new TaskIntegrator({ ...deps, sync: new DeliverySynchronizer(deps) })
}
let faults: Faults = null
export function setFaults(next: Faults): void {
  faults = next
}

export let t: TestApp
let runner: FakeRunner
export let dataDir: string
export let origin: string
export let project: Awaited<ReturnType<TestApp['createProject']>>
let branches = 0

export async function git(...args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...args], { cwd: origin })
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

// Answers integration jobs with the runner's real git code
export function serve(peer: FakeRunner, intercept: () => Faults = () => null): void {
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
export async function reconnect(): Promise<void> {
  runner?.close()
  runner = await FakeRunner.connect(t.server!.url)
  serve(runner, () => faults)
}

export function useTaskIntegration(): void {
  // Real git processes, so these need more time than the default on a busy machine
  vi.setConfig({ testTimeout: 30_000 })

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    dataDir = await createTestDataDir()
    origin = join(dirname(dataDir), 'origin')
    project = await t.createProject({ repository: TEST_REPOSITORY })
    t.github.branchHead = async (_, branch) => git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => null)
    t.github.deleteBranch = async (_, branch) => void await git('branch', '-D', branch)
    await reconnect()
  })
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
}

export async function createDelivery() {
  const branch = `delivery-${++branches}`
  await git('branch', branch, 'main')
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, createdBy: t.actor, title: 'Feature', reviewMode: 'parent', branch }).returning()
  return { ...delivery!, branch, base: await git('rev-parse', branch) }
}

// A task in Ready to merge: reviewed and approved on its own branch, cut from `base`
export async function approved(delivery: Awaited<ReturnType<typeof createDelivery>>, file: string, text = `${file}\n`, input = {}) {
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

export const row = async (task: { id: string }) => (await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id)))[0]!
export const submission = async (task: { submissionId: string }) => (await t.db.select().from(schema.taskSubmissions).where(eq(schema.taskSubmissions.id, task.submissionId)))[0]!
export const ops = (parentId: string) => t.db.select().from(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, parentId)).orderBy(schema.taskIntegrationOperations.leaseEpoch)
export const trailers = async (branch: string, id: string) => (await git('log', '--format=%H', '--fixed-strings', `--grep=Corral-Submission: ${id}`, branch)).split('\n').filter(Boolean)
// Each pass a poll apart, as the orchestrator's passes are once CI is slow
export const tick = () => t.mergePass()
