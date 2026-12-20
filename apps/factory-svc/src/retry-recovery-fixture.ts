import type { ActionableInboxItem, Inbox, PlanThreadItem, RunJob } from '@corral/contracts'
import { schema } from '@corral/db'
import { databaseFixture } from '@corral/db/testing'
import { eq } from 'drizzle-orm'
import { afterAll, expect } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { triageCap } from './retry-recovery.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

const { tasks, runs, agents, turns } = schema

// What the retry-recovery*.test.ts files share: one app and runner per driver
// for the file, and the ways a task gets stopped. Call it inside the file's
// `describe.each`; `started` hands over the app and runner once they exist.
export function recoveryFixture(driver: 'pglite' | 'postgres', started: (t: TestApp, runner: FakeRunner) => void) {
  let t: TestApp
  let runner: FakeRunner
  databaseFixture(driver, async () => {
    t = await createTestApp(driver, { listen: true })
    runner = await FakeRunner.connect(t.server!.url, [], 'recovery', { slots: 50 })
    await t.db.update(agents).set({ concurrency: 50 })
    started(t, runner)
  })
  afterAll(async () => {
    runner?.close()
    await t?.close()
  })
  const row = async (id: string) => (await t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!
  async function assigned(cap = 3) {
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { failedRunCap: cap })
    const task = await t.createTask(project.slug)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })
    await t.orchestrator.scheduler.schedule()
    const job = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    return { project, task, job }
  }
  async function fail(job: RunJob, head = 'target-tip') {
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'failed', summary: 'Cannot implement this unchanged', note: 'Investigated; no changes', headSha: head })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
  }
  async function stopped() {
    const setup = await assigned()
    await fail(setup.job)
    const second = (await runner.next('run.assign', m => m.job.taskId === setup.task.id)).job
    await fail(second)
    const stop = (await row(setup.task.id)).retryStop!
    expect(stop).toMatchObject({ capped: false, sessionId: expect.any(String) })
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    return { ...setup, pm, stop }
  }
  // Needs you as the web shows it: Factory's items and Reins' waiting
  // conversations (D36), newest first
  const needsYou = async (): Promise<ActionableInboxItem[]> => {
    const factory = (await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox).needsYou
    const reins = await t.request('GET', '/api/reins/attention').then(r => r.json()) as PlanThreadItem[]
    return [...factory, ...reins].sort((a, b) => b.at.localeCompare(a.at))
  }
  const mine = async (projectId: string) => (await needsYou()).filter(i => i.project?.id === projectId)
  // Triage is a Reins conversation: its turns, not Factory runs (D36)
  const triageTurns = (conversationId: string) => t.db.select().from(turns).where(eq(turns.conversationId, conversationId))
  const turnState = async (turnId: string) => (await t.db.select().from(turns).where(eq(turns.id, turnId)))[0]!
  const act = (taskId: string, input: object) => t.request('POST', `/api/inbox/${taskId}/actions`, input)

  async function stoppedInReview() {
    const { task, project, job } = await assigned(6)
    t.github.setBranch(project.repository, job.branch!, 'reviewed-head')
    for (const c of task.acceptanceCriteria) await runner.call(job.runId, job.leaseEpoch, 'attach_evidence', { criterionId: c.id, kind: 'note', note: 'Evidence' })
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'pr_opened', summary: 'Done', note: 'Opened the PR', headSha: 'reviewed-head' }))
      .toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    const reviewers: RunJob[] = []
    for (let attempt = 0; attempt < 2; attempt++) {
      const reviewer = (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'reviewer')).job
      reviewers.push(reviewer)
      runner.send({ type: 'run.ended', runId: reviewer.runId, leaseEpoch: reviewer.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: reviewer.headSha })
      await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, reviewer.runId)))[0]!.state).toBe('failed')
      await t.orchestrator.scheduler.schedule()
    }
    const stop = (await row(task.id)).retryStop!
    expect(stop).toMatchObject({ status: 'agent_review', sessionId: expect.any(String) })
    return { task, project, stop, pm: await runner.nextTurn(m => m.planSessionId === stop.sessionId) }
  }

  async function finishPm(pm: TurnJob, text = 'PM findings are on the task; no plan or question.') {
    runner.send({ type: 'run.events', runId: pm.runId, leaseEpoch: pm.leaseEpoch, events: [{ type: 'message', text }] })
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
  }

  // A cap reached outside any run, as the merge and integration paths do
  async function capped(status: 'failed' | 'blocked' = 'failed') {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status, statusReason: 'GitHub refused the merge 3 times: head moved' }).where(eq(tasks.id, task.id))
    await triageCap(t.db, task.id, status === 'failed')
    return { project, task }
  }

  return { row, assigned, fail, stopped, needsYou, mine, triageTurns, turnState, act, stoppedInReview, finishPm, capped }
}
