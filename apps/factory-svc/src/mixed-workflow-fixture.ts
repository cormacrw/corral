import type { DeliveryHistoryEntry, Inbox, RunJob } from '@corral/contracts'
import { schema } from '@corral/db'
import { and, asc, eq } from 'drizzle-orm'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { inspectDeliveryRebase, prepareDeliveryRebase, pushDeliveryRebase } from '../../../apps/runner/src/factory/delivery-rebase.ts'
import { exec } from '../../../apps/runner/src/stable/exec.ts'
import { inspectIntegration, prepareIntegration, pushIntegration } from '../../../apps/runner/src/factory/integration.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

// Shared by the mixed-workflow test files.
// The whole mixed workflow (D27): a real server, the real runner git code and a
// real origin, with only the agents and GitHub's PR records played by the test.
// GitHub's merges and branch updates are real git operations here, so what ends
// up on a branch is what the workflow actually produced. Each test gets its own
// database and repository, and `crash` is a restart on the same database.

export type Job = Parameters<FakeRunner['onJob']>[0]
export type Task = Awaited<ReturnType<TestApp['createTask']>>
export type Project = Awaited<ReturnType<TestApp['createProject']>>

export let t: TestApp
export let runner: FakeRunner
export let dataDir: string
export let origin: string
export let project: Project
type Faults = (job: Job, real: () => Promise<unknown>) => Promise<unknown>
let faults: Faults | null
export let merged: { number: number, base: string, sha: string }[]

export async function git(...args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'core.editor=true', ...args], { cwd: origin })
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

export const isAncestor = (a: string, b: string) => git('merge-base', '--is-ancestor', a, b).then(() => true, () => false)
export const branchExists = (branch: string) => git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => null)

export async function commitOn(branch: string, file: string, text: string): Promise<string> {
  await git('checkout', '--quiet', branch)
  await writeFile(join(origin, file), text)
  await git('add', '.')
  await git('commit', '--quiet', '-m', `Change ${file}`)
  const head = await git('rev-parse', 'HEAD')
  await git('checkout', '--quiet', 'main')
  return head
}

// GitHub, as far as this workflow can tell, on the real repository
export function connectGitHub(): void {
  const { github } = t
  github.branchHead = async (_, branch) => branchExists(branch)
  github.deleteBranch = async (_, branch) => void await git('branch', '-D', branch)
  github.createBranch = async (_, branch, sha) => void await git('branch', branch, sha)
  github.behindBy = async (_, base, head) => Number(await git('rev-list', '--count', `${head}..${base}`))
  github.compare = async (_, base, head) => {
    const mergeBase = await git('merge-base', base, head)
    const names = (await git('diff', '--name-status', '--no-renames', mergeBase, head)).split('\n').filter(Boolean).map(line => line.split('\t') as [string, string])
    const files = await Promise.all(names.map(async ([status, filename]) => ({ filename, status: status === 'A' ? 'added' : status === 'D' ? 'removed' : 'modified', additions: 1, deletions: 0, sha: '', patch: await git('diff', mergeBase, head, '--', filename) })))
    return { mergeBase, files }
  }
  const live = async (branch: string) => github.setBranch(TEST_REPOSITORY, branch, await git('rev-parse', branch))
  const { openPullRequest, getPullRequest, findOpenPullRequest } = github
  github.openPullRequest = async (repository, input) => {
    await live(input.head)
    return openPullRequest.call(github, repository, input)
  }
  github.findOpenPullRequest = async (repository, branch) => {
    await live(branch).catch(() => null)
    return findOpenPullRequest.call(github, repository, branch)
  }
  github.getPullRequest = async (repository, number) => {
    const pr = github.pulls.get(number)
    if (pr && !pr.merged) {
      await live(pr.head)
      pr.mergeableState = await isAncestor(pr.base, pr.head) ? 'clean' : 'behind'
    }
    return getPullRequest.call(github, repository, number)
  }
  github.updateBranch = async (_, { number }, expected) => {
    const pr = github.pulls.get(number)!
    if (await git('rev-parse', pr.head) !== expected) return false
    await git('checkout', '--quiet', pr.head)
    const rebased = await git('rebase', '--quiet', pr.base).then(() => true, async () => {
      await git('rebase', '--abort')
      return false
    })
    await git('checkout', '--quiet', 'main')
    return rebased
  }
  // The squash happens on the base, with the head check GitHub makes
  github.merge = async (_, number, method, expected) => {
    const pr = github.pulls.get(number)!
    if (await git('rev-parse', pr.head) !== expected) return { merged: false, sha: null, message: 'Head branch was modified' }
    await git('checkout', '--quiet', pr.base)
    await git('merge', '--quiet', '--squash', pr.head)
    await git('commit', '--quiet', '-m', `${pr.title} (#${number})`)
    const sha = await git('rev-parse', 'HEAD')
    await git('checkout', '--quiet', 'main')
    Object.assign(pr, { state: 'closed', merged: true, mergeCommitSha: sha })
    merged.push({ number, base: pr.base, sha })
    return { merged: true, sha, message: 'Merged' }
  }
}

// An importer can't assign to `faults`, so a test sets its own through here
export function setFaults(next: Faults | null): void {
  faults = next
}

// Connects the runner and makes it the group's `runner`
export async function connectRunner(id = 'r1'): Promise<FakeRunner> {
  const next = await FakeRunner.connect(t.server!.url, [], id)
  const fallback = next.onJob
  next.onJob = async (job) => {
    const real = async () => {
      switch (job.kind) {
        case 'integration_prepare': return prepareIntegration(dataDir, null, job)
        case 'integration_push': return pushIntegration(dataDir, job)
        case 'integration_inspect': return inspectIntegration(dataDir, job)
        case 'delivery_rebase_prepare': return prepareDeliveryRebase(dataDir, null, job)
        case 'delivery_rebase_push': return pushDeliveryRebase(dataDir, job)
        case 'delivery_rebase_inspect': return inspectDeliveryRebase(dataDir, job)
        default: return fallback(job)
      }
    }
    return (faults ? await faults(job, real) : await real()) as Awaited<ReturnType<FakeRunner['onJob']>>
  }
  runner = next
  return next
}

// Each test file of the group calls this once, at the top
export function useMixedWorkflow(): void {
  vi.setConfig({ testTimeout: 60_000 })
  beforeEach(async () => {
    // An agent running these tests has a push URL that always fails
    vi.stubEnv('GIT_CONFIG_COUNT', '0')
    // The process that dies logs the failed writes it attempts
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    faults = null
    merged = []
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(schema.agents).set({ concurrency: 20, wakeIntervalSeconds: null })
    dataDir = await createTestDataDir()
    origin = join(dirname(dataDir), 'origin')
    project = await t.createProject({ repository: TEST_REPOSITORY })
    connectGitHub()
  })
  afterEach(async () => {
    faults = null
    runner?.close()
    await t?.close()
    vi.restoreAllMocks()
  })
}

export async function capture(name: string, data: unknown) {
  if (process.env.CORRAL_DELIVERY_EVIDENCE_DIR) await writeFile(join(process.env.CORRAL_DELIVERY_EVIDENCE_DIR, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2))
}

export const tick = () => t.orchestrator.mergePass()
export async function passes(count = 4) {
  for (let n = 0; n < count; n++) await tick()
}
// A pass the delivery's backoffs let through: anything that merges goes this way,
// and a test that expects nothing to happen would otherwise prove nothing
export async function mergePasses(count: number) {
  for (let n = 0; n < count; n++) await t.mergePass()
}

export const taskRow = async (id: string) => (await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0]!
export const deliveryRow = async (id: string) => (await t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, id)))[0]!
export const ops = (parentId: string) => t.db.select().from(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, parentId)).orderBy(asc(schema.taskIntegrationOperations.leaseEpoch))
export const journal = async (parentId: string) => (await ops(parentId)).map(o => ({ kind: o.kind, state: o.state, error: o.error, expected: o.expectedTargetSha.slice(0, 8), result: o.resultHeadSha?.slice(0, 8) ?? null, fix: o.fix }))
export const inbox = async () => (await t.request('GET', '/api/inbox')).json() as Promise<Inbox>
export const history = async (parentId: string) => (await t.request('GET', `/api/deliveries/${parentId}/history`)).json() as Promise<DeliveryHistoryEntry[]>
export const events = async (parentId: string) => (await history(parentId)).map(e => e.event)
export const sync = async (parentId: string) => ((await (await t.request('GET', `/api/deliveries/${parentId}`)).json()) as { sync: unknown }).sync
export const log = (range: string) => git('log', '--format=%h %s', range).then(text => text.split('\n').filter(Boolean))
export const trailers = async (branch: string, submissionId: string) => (await git('log', '--format=%H', '--fixed-strings', `--grep=Corral-Submission: ${submissionId}`, branch)).split('\n').filter(Boolean)
export const submissionsOf = (taskId: string) => t.db.select().from(schema.taskSubmissions).where(eq(schema.taskSubmissions.taskId, taskId))
export const taskPrs = (deliveryBranch: string) => [...t.github.pulls.values()].filter(pr => pr.head !== deliveryBranch)

export async function createDelivery(title = 'Saved searches') {
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, createdBy: t.actor, title, reviewMode: 'parent' }).returning()
  return delivery!
}

export async function createReadyTask(parentId: string, input: Partial<Parameters<TestApp['createTask']>[1]> = {}) {
  const task = await t.createTask(project.slug, { parentId, humanReview: false, ...input })
  expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })).status).toBe(200)
  return task
}

export async function assigned(task: { id: string }, role: RunJob['role']) {
  await t.orchestrator.scheduler.schedule()
  return (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === role)).job
}

// A developer run: real commit on the branch the job names, cut from the job's base
export async function develop(task: Task, file: string, text: string, outcome: 'commit_submitted' | 'pr_opened' = 'commit_submitted') {
  const job = await assigned(task, 'developer')
  if (!await branchExists(job.branch!)) await git('branch', job.branch!, job.baseBranch!)
  const head = await commitOn(job.branch!, file, text)
  for (const c of task.acceptanceCriteria.filter(c => !c.checkedByHuman)) {
    expect(await runner.call(job.runId, job.leaseEpoch, 'attach_evidence', { criterionId: c.id, kind: 'note', note: `${file} works` })).toMatchObject({ ok: true })
  }
  const base = await git('merge-base', head, job.baseBranch!)
  expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome, note: 'Done', summary: `Adds ${file}`, headSha: head, ...outcome === 'commit_submitted' && { baseSha: base } })).toMatchObject({ ok: true })
  return { job, head }
}

export async function review(task: Task, head: string, extra: Record<string, unknown> = { outcome: 'approved' }) {
  const job = await assigned(task, 'reviewer')
  expect(job.headSha).toBe(head)
  expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { summary: 'Checked', headSha: head, criteria: task.acceptanceCriteria.filter(c => !c.checkedByHuman).map(c => ({ criterionId: c.id, met: extra.outcome === 'approved', note: 'Checked' })), ...extra })).toMatchObject({ ok: true })
}

// A PR-free task from Ready to Ready to merge, through agents only
export async function deliver(parentId: string, file: string, text = `${file}\n`, input: Partial<Parameters<TestApp['createTask']>[1]> = {}) {
  const task = await createReadyTask(parentId, input)
  const { head } = await develop(task, file, text)
  await review(task, head)
  expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', integrationProtocol: 1, prNumber: null })
  const [submission] = await submissionsOf(task.id)
  return { ...task, head, submissionId: submission!.id }
}

export async function integrationReview(parentId: string) {
  await t.orchestrator.scheduler.schedule()
  // A required check with no result on the PR holds the review until it would have appeared
  t.clock.now = new Date(t.clock.now.getTime() + 3 * 60_000 + 1_000)
  await t.orchestrator.scheduler.schedule()
  const job = (await runner.next('run.assign', m => m.job.parentId === parentId && m.job.role === 'reviewer')).job
  expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'Fits together' })).toMatchObject({ ok: true })
  return job
}

export const approveDelivery = (parentId: string, headSha: string, confirmed = {}) => t.request('POST', `/api/deliveries/${parentId}/review`, { action: 'approve', headSha, ...confirmed })

// One PR-free task on the delivery branch, reviewed and approved by the human, with
// CI required so the merge waits on the test
export async function humanApprovedDelivery(file = 'feature.txt', text = 'feature\n') {
  const delivery = await createDelivery()
  const task = await deliver(delivery.id, file, text)
  await passes(1)
  expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  await integrationReview(delivery.id)
  const { prHeadSha, branch } = await deliveryRow(delivery.id)
  expect((await approveDelivery(delivery.id, prHeadSha!)).status).toBe(200)
  return { ...delivery, branch: branch!, head: prHeadSha!, task }
}

export const passCi = (sha: string) => t.github.setChecks(sha, [{ name: 'ci', conclusion: 'success', url: null }])

// The process dies with `kind` under way: if `land`, the job's work reached the
// remote, but either way no answer ever arrives. A new process then starts on
// the same database and the same runner connects to it.
export async function crashDuring(kind: Job['kind'], land: boolean, pass: () => Promise<unknown> = t.mergePass) {
  const { promise: died, resolve } = Promise.withResolvers<void>()
  faults = async (job, real) => {
    if (job.kind !== kind) return real()
    faults = null
    if (land) await real()
    resolve()
    return new Promise(() => undefined)
  }
  void pass().catch(() => null)
  await died
  await restart()
}

export async function restart() {
  const old = runner
  await t.restart()
  old.close()
  await connectRunner()
}

// For the tests of a conflict before approval (COR-445)
export const rebases = async (parentId: string) => (await ops(parentId)).filter(o => o.kind === 'rebase')
export const fixRuns = (parentId: string) => t.db.select().from(schema.runs).where(and(eq(schema.runs.parentId, parentId), eq(schema.runs.role, 'developer')))

// A delivery with a task on its branch and another held back, so no review
// starts until the test has moved the target
export async function heldDelivery(file: string, text: string) {
  const delivery = await createDelivery()
  const held = await createReadyTask(delivery.id)
  await t.db.update(schema.tasks).set({ paused: true }).where(eq(schema.tasks.id, held.id))
  const task = await deliver(delivery.id, file, text)
  await passes(1)
  expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  return { ...delivery, branch: (await deliveryRow(delivery.id)).branch!, held }
}

export async function finishHeld({ held }: { held: Task }, file: string) {
  await t.db.update(schema.tasks).set({ paused: false }).where(eq(schema.tasks.id, held.id))
  const { head } = await develop(held, file, `${file}\n`)
  await review(held, head)
  await passes(2)
  expect(await taskRow(held.id)).toMatchObject({ status: 'merged' })
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
}

export async function approveAtHead(parentId: string) {
  const { prHeadSha, reviewState } = await deliveryRow(parentId)
  expect(reviewState).toBe('human_review')
  expect((await approveDelivery(parentId, prHeadSha!)).status).toBe(200)
}

export async function fixJob(parentId: string) {
  await t.orchestrator.scheduler.schedule()
  return (await runner.next('run.assign', m => m.job.parentId === parentId && m.job.role === 'developer')).job
}

export async function resolveOn(branch: string, onto: string, file: string, text: string) {
  await git('checkout', '--quiet', branch)
  await git('rebase', onto).catch(() => null)
  await writeFile(join(origin, file), text)
  await git('add', '.')
  await git('rebase', '--continue')
  const resolved = await git('rev-parse', 'HEAD')
  await git('checkout', '--quiet', 'main')
  return resolved
}

export async function reportFix(job: RunJob, headSha: string, file: string, behaviourChanged = false) {
  expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'pr_updated', summary: 'Kept both sides', note: 'Resolved', headSha, behaviourChanged, conflictedFiles: [file] })).toMatchObject({ ok: true })
  await mergePasses(1)
}
