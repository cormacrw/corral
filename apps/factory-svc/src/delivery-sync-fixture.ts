import { schema } from '@corral/db'
import { eq, inArray, isNotNull } from 'drizzle-orm'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest'
import { inspectDeliveryRebase, prepareDeliveryRebase, pushDeliveryRebase } from '../../../apps/runner/src/factory/delivery-rebase.ts'
import { exec } from '../../../apps/runner/src/stable/exec.ts'
import { inspectIntegration, prepareIntegration, pushIntegration } from '../../../apps/runner/src/factory/integration.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'
import { recordTaskSubmission } from './task-submissions.ts'
import { insertDeliveries, type DeliveryInput } from './test-deliveries.ts'

// The fixture the delivery-sync test files share: the real runner git code against a
// real origin, with the real server deciding. Each file calls `useDeliverySync()`
// once and gets its own app, repository and runner.
type Job = Parameters<FakeRunner['onJob']>[0]
type Faults = (job: Job, real: () => Promise<unknown>) => Promise<unknown>
let faults: Faults | null = null
// What the runner does with its next jobs, instead of the real thing
export function setFaults(next: Faults | null): void {
  faults = next
}

export let t: TestApp
export let runner: FakeRunner
let dataDir: string
export let origin: string
export let project: Awaited<ReturnType<TestApp['createProject']>>
let branches = 0
// A number no branch or file in this repository has used
export const nextBranch = () => ++branches
let priorParentIds = new Set<string>()

export async function git(...args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...args], { cwd: origin })
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

export function useDeliverySync(): void {
  // Real git processes, so these need more time than the default on a busy machine
  vi.setConfig({ testTimeout: 30_000 })

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(schema.agents).set({ concurrency: 20, wakeIntervalSeconds: null })
    dataDir = await createTestDataDir()
    origin = join(dirname(dataDir), 'origin')
    project = await t.createProject({ repository: TEST_REPOSITORY })
    t.github.branchHead = async (_, branch) => git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => null)
    t.github.deleteBranch = async (_, branch) => void await git('branch', '-D', branch)
    t.github.createBranch = async (_, branch, sha) => void await git('branch', branch, sha).catch(() => null)
    // PRs stay fake, but their heads are the real branch's
    const live = async (branch: string) => t.github.setBranch(TEST_REPOSITORY, branch, await git('rev-parse', branch))
    const { openPullRequest, getPullRequest, findOpenPullRequest } = t.github
    t.github.openPullRequest = async (repository, input) => {
      await live(input.head)
      return openPullRequest.call(t.github, repository, input)
    }
    t.github.findOpenPullRequest = async (repository, branch) => {
      await live(branch).catch(() => null)
      return findOpenPullRequest.call(t.github, repository, branch)
    }
    t.github.getPullRequest = async (repository, number) => {
      const pr = t.github.pulls.get(number)
      if (pr && !pr.merged) await live(pr.head)
      return getPullRequest.call(t.github, repository, number)
    }
    t.github.behindBy = async (_, base, head) => Number(await git('rev-list', '--count', `${head}..${base}`))
    t.github.compare = async (_, base, head) => {
      const mergeBase = await git('merge-base', base, head)
      const names = (await git('diff', '--name-status', '--no-renames', mergeBase, head)).split('\n').filter(Boolean).map(line => line.split('\t') as [string, string])
      const files = await Promise.all(names.map(async ([status, filename]) => ({ filename, status: status === 'A' ? 'added' : status === 'D' ? 'removed' : 'modified', additions: 1, deletions: 0, sha: '', patch: await git('diff', mergeBase, head, '--', filename) })))
      return { mergeBase, files }
    }
    runner = await FakeRunner.connect(t.server!.url)
    const fallback = runner.onJob
    runner.onJob = async (job) => {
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
  })
  afterAll(async () => {
    runner?.close()
    await t?.close()
  })
  beforeEach(async () => {
    priorParentIds = new Set((await t.db.select({ id: schema.deliveries.id }).from(schema.deliveries)).map(e => e.id))
    // An agent running these tests has a push URL that always fails
    vi.stubEnv('GIT_CONFIG_COUNT', '0')
    faults = null
    t.orchestrator.gate.stopped = false
    await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
    // Earlier tests' work must not fill the runner's slots
    await t.orchestrator.controls.stopAll(t.actor).catch(() => null)
    await t.orchestrator.controls.resumeAll(t.actor).catch(() => null)
    t.orchestrator.gate.stopped = false
    await t.db.update(schema.tasks).set({ status: 'blocked', statusReason: 'Done with', leaseRunId: null, leaseRole: null, leaseExpiresAt: null, leaseHeartbeatAt: null }).where(inArray(schema.tasks.status, ['ready_to_merge', 'ready', 'in_progress', 'agent_review']))
    // Nor may their deliveries, which would claim reviewers and rebase on every pass
    await t.db.update(schema.deliveries).set({ reviewState: 'merged' })
    await t.db.update(schema.runs).set({ state: 'interrupted', endedAt: new Date() }).where(isNotNull(schema.runs.parentId))
    await git('checkout', '--quiet', '--force', 'main')
  })

  // Optional evidence records the API's responses, not assertion or gate output.
  afterEach(async () => {
    if (!process.env.CORRAL_DELIVERY_EVIDENCE_DIR) return
    const fresh = (await t.db.select().from(schema.deliveries)).filter(e => !priorParentIds.has(e.id))
    const responses = []
    for (const delivery of fresh) {
      for (const path of [`/api/deliveries/${delivery.id}`, `/api/deliveries/${delivery.id}/history`]) {
        const response = await fetch(`${t.server!.url}${path}`)
        responses.push({ method: 'GET', path, status: response.status, body: await response.json() })
      }
    }
    const response = await fetch(`${t.server!.url}/api/runs`)
    const allRuns = await response.json() as { parentId: string | null }[]
    responses.push({ method: 'GET', path: '/api/runs', status: response.status, body: allRuns.filter(r => fresh.some(e => e.id === r.parentId)) })
    await capture(`${expect.getState().currentTestName!.replace(/[^a-z0-9]+/gi, '-').slice(-150)}.json`, { scenario: expect.getState().currentTestName, transport: 'HTTP on isolated server; real git; fixture GitHub PRs and checks', responses })
  })
}

// A new connection that answers jobs as the old one did, with nothing left over
export async function reconnectRunner(): Promise<void> {
  const jobs = runner.onJob
  runner.close()
  runner = await FakeRunner.connect(t.server!.url)
  runner.onJob = jobs
}

export async function capture(name: string, data: unknown) {
  if (process.env.CORRAL_DELIVERY_EVIDENCE_DIR) await writeFile(join(process.env.CORRAL_DELIVERY_EVIDENCE_DIR, name), JSON.stringify(data, null, 2))
}

export async function captureDelivery(name: string, parentId: string, extra: Record<string, unknown> = {}) {
  if (!process.env.CORRAL_DELIVERY_EVIDENCE_DIR) return
  const responses = []
  for (const path of [`/api/deliveries/${parentId}`, `/api/deliveries/${parentId}/history`, '/api/runs']) {
    const response = await fetch(`${t.server!.url}${path}`)
    const body = await response.json() as unknown
    responses.push({ method: 'GET', path, status: response.status, body: path === '/api/runs' ? (body as { parentId: string | null }[]).filter(r => r.parentId === parentId) : body })
  }
  await capture(name, { ...extra, responses })
}

export const journal = async (parentId: string) => (await ops(parentId)).map(o => ({ kind: o.kind, state: o.state, expectedDeliveryHead: o.expectedTargetSha, ontoSha: o.ontoSha, result: o.resultHeadSha, fix: o.fix, conflictFiles: o.conflictFiles, error: o.error }))

export async function commitOn(branch: string, file: string, text: string): Promise<string> {
  await git('checkout', '--quiet', branch)
  await writeFile(join(origin, file), text)
  await git('add', '.')
  await git('commit', '--quiet', '-m', `Change ${file}`)
  const head = await git('rev-parse', 'HEAD')
  await git('checkout', '--quiet', 'main')
  return head
}

// A delivery with `shared.txt` on main and the delivery's own version of it
export async function createDelivery(values: Partial<DeliveryInput> = {}) {
  const file = `shared-${++branches}.txt`
  await commitOn('main', file, 'line\n')
  const branch = `delivery-${branches}`
  await git('branch', branch, 'main')
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, createdBy: t.actor, title: 'Feature', reviewMode: 'parent', branch, ...values }).returning()
  const head = await commitOn(branch, `${branch}.txt`, 'task work\n')
  return { ...delivery!, branch, head, file }
}

// A task in Ready to merge, approved on its own branch
export async function approved(delivery: { id: string, branch: string }, file: string) {
  const branch = `task-${++branches}`
  await git('branch', branch, delivery.branch)
  const base = await git('rev-parse', delivery.branch)
  const head = await commitOn(branch, file, `${file}\n`)
  const task = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false })
  await t.db.update(schema.tasks).set({ branch, integrationProtocol: 1 }).where(eq(schema.tasks.id, task.id))
  const submission = await recordTaskSubmission(t.db, { taskId: task.id, submittedHeadSha: head, baseSha: base })
  await t.db.update(schema.taskSubmissions).set({ agentApprovedHeadSha: head }).where(eq(schema.taskSubmissions.id, submission.id))
  await t.db.update(schema.tasks).set({ status: 'ready_to_merge', headSha: head }).where(eq(schema.tasks.id, task.id))
  return task
}

export const tick = () => t.orchestrator.mergePass()
export const ops = (parentId: string) => t.db.select().from(schema.taskIntegrationOperations).where(eq(schema.taskIntegrationOperations.parentId, parentId)).orderBy(schema.taskIntegrationOperations.leaseEpoch)
export const reload = async (id: string) => (await t.db.select().from(schema.deliveries).where(eq(schema.deliveries.id, id)))[0]!
export const deliveryApi = async (id: string) => (await t.request('GET', `/api/deliveries/${id}`)).json() as Promise<{ sync: unknown, reviewState: string | null }>
export const taskRow = async (id: string) => (await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0]!
export const isAncestor = (a: string, b: string) => git('merge-base', '--is-ancestor', a, b).then(() => true, () => false)
export const needsYou = async (id: string) => ((await (await t.request('GET', '/api/inbox')).json()) as { needsYou: { id: string, parentId?: string, type?: string, stopped?: { error: string, fix: string | null } }[] }).needsYou.filter(i => i.parentId === id || i.id === id)

// Target and delivery both change `file`, so the rebase can only conflict
export async function conflicted() {
  const delivery = await createDelivery()
  await commitOn(delivery.branch, delivery.file, 'task version\n')
  const head = await git('rev-parse', delivery.branch)
  const onto = await commitOn('main', delivery.file, 'target version\n')
  const done = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false })
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, done.id))
  return { ...delivery, head, onto, done }
}

// Has the developer do the rebase in a clone-free way: on the candidate branch
export async function resolve(branch: string, onto: string, file: string, text: string): Promise<string> {
  await git('checkout', '--quiet', branch)
  await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'rebase', onto], { cwd: origin })
  await writeFile(join(origin, file), text)
  await git('add', '.')
  await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'core.editor=true', 'rebase', '--continue'], { cwd: origin })
  const head = await git('rev-parse', 'HEAD')
  await git('checkout', '--quiet', 'main')
  return head
}

// ── Approval across rebases (COR-291) ───────────────────────────────────────

export const inbox = async () => (await t.request('GET', '/api/inbox')).json() as Promise<{ needsYou: { id: string, type: string, decision?: { question: string, alternatives: { label: string }[], affectedChanges: string[] } }[] }>
export const history = async (id: string) => (await t.request('GET', `/api/deliveries/${id}/history`)).json() as Promise<{ event: string, text: string, detail: Record<string, unknown> }[]>
export const approvalEvents = async (id: string) => (await history(id)).filter(e => e.event.startsWith('approval_'))

export const decision = {
  question: 'Should exports keep filtering?',
  bindingDecision: 'D31 changed on the target',
  alternatives: [
    { label: 'Keep filtering', effect: 'Stays as approved', changesBehaviour: false },
    { label: 'Follow the target', effect: 'Exports every row', changesBehaviour: true }
  ],
  affectedChanges: ['target: export everything', 'task: filtered exports']
}

// An open delivery PR at its head, approved by the human
export async function humanApproved<E extends { id: string, branch: string, head: string }>(delivery: E) {
  const pr = await t.github.openPullRequest(TEST_REPOSITORY, { head: delivery.branch, base: 'main', title: 'Feature', body: '' })
  await t.db.update(schema.deliveries).set({ prNumber: pr.number, prHeadSha: delivery.head, reviewState: 'ready_to_merge', approvedHeadSha: delivery.head, approvedBaseSha: 'old-base' }).where(eq(schema.deliveries.id, delivery.id))
  return delivery
}

export async function closePr(delivery: { id: string }, state: 'open' | 'closed') {
  const { prNumber } = await reload(delivery.id)
  t.github.pulls.get(prNumber!)!.state = state
}

export async function finished<E extends { id: string }>(delivery: E) {
  const task = await t.createTask(project.slug, { parentId: delivery.id })
  await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, task.id))
  return delivery
}

// ── Developer runs on the delivery (D29)

export const fixJob = async (parentId: string) => {
  await t.orchestrator.scheduler.schedule()
  return (await runner.next('run.assign', m => m.job.role === 'developer' && m.job.parentId === parentId && m.job.taskId === null)).job
}
export const fixReport = (job: { runId: string, leaseEpoch: number }, report: Record<string, unknown>) => runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'pr_updated', summary: 'Kept both sides', note: 'Resolved the conflict', ...report })
export const fixDelivery = async (id: string) => (await t.request('GET', `/api/deliveries/${id}`)).json() as Promise<{ sync: Record<string, unknown> | null, reviewState: string, fixes: { runId: string, fix: string, reason: string, behaviourChanged: boolean | null, reReviewed: boolean | null }[], tasks: unknown[] }>

export async function conflictFix<E extends { id: string, onto: string, file: string }>(delivery: E, text = 'target version\ndelivery version\n') {
  await tick()
  const [operation] = await ops(delivery.id)
  const job = await fixJob(delivery.id)
  const resolved = await resolve(job.branch!, delivery.onto, delivery.file, text)
  return { operation: operation!, job, resolved }
}
