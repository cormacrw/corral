import type { ActionableInboxItem, Inbox, PlanThreadItem, RunJob, TaskInboxItem } from '@corral/contracts'
import { schema } from '@corral/db'
import { databaseFixture } from '@corral/db/testing'
import { asc, eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { humanInput, triageCap } from './retry-recovery.ts'
import { loadInbox } from './inbox.ts'
import { STOP } from './run-stops.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

const { tasks, runs, agents, turns } = schema

describe.each(['pglite', 'postgres'] as const)('no-progress recovery on %s', (driver) => {
  let t: TestApp
  let runner: FakeRunner
  databaseFixture(driver, async () => {
    t = await createTestApp(driver, { listen: true })
    runner = await FakeRunner.connect(t.server!.url, [], 'recovery', { slots: 50 })
    await t.db.update(agents).set({ concurrency: 50 })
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

  it('stops after two unchanged failures, persists one visible PM turn and resumes on a target change', async () => {
    const { task, project, pm } = await stopped()
    for (let i = 0; i < 3; i++) await t.orchestrator.scheduler.schedule()
    const history = await t.db.select().from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.number))
    expect(history.map(r => r.role)).toEqual(['developer', 'developer'])
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
    // Stopping triage must not be mistaken for new human task input or
    // cause another automatic PM turn for this episode.
    await t.reins!.turns.stop(pm.runId, 'Stopped by the human', { human: true })
    await t.orchestrator.scheduler.schedule()
    expect((await row(task.id)).retryStop).not.toBeNull()
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
    expect(pm.prompt).toContain(task.ref)
    expect(await mine(task.projectId)).toMatchObject([{ id: task.id, type: 'stopped' }])
    t.clock.now = new Date(t.clock.now.getTime() + 6 * 60_000)
    t.github.setBranch(project.repository, 'main', 'changed-target')
    await t.orchestrator.scheduler.schedule()
    const resumed = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    expect(resumed.role).toBe('developer')
    expect((await row(task.id)).retryStop).toBeNull()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  })

  it('hides a stop while Reins triages it, and shows it when Reins cannot say', async () => {
    const { task } = await stopped()
    expect((await mine(task.projectId)).map(i => i.id)).not.toContain(task.id)
    const unreachable = { triage: () => Promise.reject(new Error('Reins is down')) }
    const listed = await loadInbox(t.db, t.runner, unreachable)
    expect(listed.needsYou).toContainEqual(expect.objectContaining({ id: task.id, type: 'stopped' }))
    await t.db.update(tasks).set({ deletedAt: new Date() }).where(eq(tasks.id, task.id))
  })

  it('keeps the PM triage lease independent when resumed worker work expires', async () => {
    const { task, project, pm } = await stopped()
    t.clock.now = new Date(t.clock.now.getTime() + 6 * 60_000)
    t.github.setBranch(project.repository, 'main', 'new-target')
    await t.orchestrator.scheduler.schedule()
    await runner.next('run.assign', m => m.job.taskId === task.id)
    const expired = new Date(t.clock.now.getTime() - 1000)
    await t.db.update(tasks).set({ leaseExpiresAt: expired }).where(eq(tasks.id, task.id))
    await t.db.update(turns).set({ leaseExpiresAt: expired }).where(eq(turns.id, pm.runId))
    await t.reins!.turns.peer.runnerHeartbeat('recovery', [{ runId: pm.runId, leaseEpoch: pm.leaseEpoch }], t.clock.now.getTime())
    expect((await turnState(pm.runId)).leaseExpiresAt!.getTime()).toBeGreaterThan(t.clock.now.getTime())
    expect((await row(task.id)).leaseExpiresAt).toEqual(expired)
  })

  it('lets PM comment on implementation recovery without a human question', async () => {
    const { task, pm } = await stopped()
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'get_task', { taskRef: task.ref })).toMatchObject({ ok: true })
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'The parser uses the wrong field; propose a fix to read targetBranch before retrying.' })).toMatchObject({ ok: true })
    expect(await mine(task.projectId)).toEqual([])
    await finishPm(pm)
    for (let i = 0; i < 3; i++) await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', leaseRunId: null, retryStop: { capped: false } })
    const items = await mine(task.projectId)
    expect(items).toMatchObject([{ id: task.id, taskId: task.id, type: 'stopped', body: expect.stringContaining('The parser uses the wrong field') }])
    expect(items).toHaveLength(1)
    expect((await t.db.select().from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.number))).map(r => r.role)).toEqual(['developer', 'developer'])
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
  })

  it('says triage found nothing when no PM comment exists, and ignores findings from an earlier stop', async () => {
    const first = await stopped()
    expect(await runner.call(first.pm.runId, first.pm.leaseEpoch, 'add_comment', { taskRef: first.task.ref, body: 'Findings from the first stop.' })).toMatchObject({ ok: true })
    await finishPm(first.pm)
    expect((await act(first.task.id, { action: 'retry' })).status).toBe(200)
    await t.request('PATCH', `/api/projects/${first.project.slug}`, { failedRunCap: 9 })
    await t.orchestrator.scheduler.schedule()
    await fail((await runner.next('run.assign', m => m.job.taskId === first.task.id)).job)
    await fail((await runner.next('run.assign', m => m.job.taskId === first.task.id)).job)
    const stop = (await row(first.task.id)).retryStop!
    expect(stop.sessionId).not.toBe(first.stop.sessionId)
    await finishPm(await runner.nextTurn(m => m.planSessionId === stop.sessionId), 'Nothing to add.')
    const [item] = await mine(first.project.id) as TaskInboxItem[]
    expect(item).toMatchObject({ type: 'stopped' })
    expect(item!.body).not.toContain('Findings from the first stop')
  })

  it('keeps a stopped task in Needs you when triage fails', async () => {
    const { task, pm, stop } = await stopped()
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
    await t.orchestrator.scheduler.schedule()
    const items = await mine(task.projectId)
    expect(items.map(i => i.id).sort()).toEqual([stop.sessionId, task.id].sort())
    expect(items.find(i => i.id === task.id)).toMatchObject({ type: 'stopped' })
  })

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

  it('lists an agent_review stop and retries the reviewer without moving its status', async () => {
    const { task, project, pm } = await stoppedInReview()
    await finishPm(pm)
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'stopped' }])
    const failedRuns = (await row(task.id)).failedRuns
    expect((await act(task.id, { action: 'retry' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status: 'agent_review', failedRuns, retryStop: null })
    expect((await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'reviewer' && m.job.runId !== undefined)).job.role).toBe('reviewer')
    expect(await mine(project.id)).toEqual([])
    const resolved = (await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox).resolved
    expect(resolved.some(i => i.taskId === task.id)).toBe(true)
  })

  it('keeps an agent_review stop visible after comment-only triage', async () => {
    const { task, project, pm } = await stoppedInReview()
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'The review checkout is missing the fixture.' })).toMatchObject({ ok: true })
    expect(await mine(project.id)).toEqual([])
    await finishPm(pm)
    for (let i = 0; i < 2; i++) await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'agent_review', leaseRunId: null, retryStop: { capped: false } })
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'stopped', body: expect.stringContaining('The review checkout is missing the fixture.') }])
  })

  it('keeps an agent_review stop visible when triage fails', async () => {
    const { task, project, pm, stop } = await stoppedInReview()
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
    await t.orchestrator.scheduler.schedule()
    const items = await mine(project.id)
    expect(items.map(i => i.id).sort()).toEqual([stop.sessionId, task.id].sort())
    expect(items.find(i => i.id === task.id)).toMatchObject({ type: 'stopped' })
  })

  it.each([
    ['backlog', 'backlog'],
    ['in_progress', 'in_progress'],
    ['ready', 'in_progress']
  ] as const)('resolves an idle stop to %s, clearing it', async (to, status) => {
    const { task, pm } = await stopped()
    await finishPm(pm)
    const { failedRuns } = await row(task.id)
    expect((await act(task.id, { action: 'resolve', to, text: 'Try the target branch.' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status, failedRuns, retryStop: null })
    expect(await mine(task.projectId)).toEqual([])
  })

  it('sends a stopped task back to the Backlog', async () => {
    const { task, pm } = await stopped()
    await finishPm(pm)
    expect((await act(task.id, { action: 'send_back' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status: 'backlog', retryStop: null })
    await t.orchestrator.scheduler.schedule()
    expect(await mine(task.projectId)).toEqual([])
    expect((await t.db.select().from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.number))).map(r => r.role)).toEqual(['developer', 'developer'])
    expect(await triageTurns(pm.planSessionId)).toHaveLength(1)
  })

  it('carries a stopped task on with human direction, leaving the failed-run counter alone', async () => {
    const { task, pm } = await stopped()
    await finishPm(pm)
    const { failedRuns } = await row(task.id)
    expect((await act(task.id, { action: 'clarify', text: 'Read the configured target branch instead.' })).status).toBe(200)
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', failedRuns, retryStop: null })
    await t.orchestrator.scheduler.schedule()
    expect((await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job.prompt).toContain('Read the configured target branch instead.')
  })

  it('refuses retry and the status menu on a task that is not stopped', async () => {
    const { task, project } = await assigned()
    expect((await act(task.id, { action: 'retry' })).status).toBe(409)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'release_stop', to: null })).status).toBe(400)
  })

  it('shows a structured PM question in Needs you and resumes after the human answers', async () => {
    const { task, pm, stop } = await stopped()
    const question = { question: 'Blocked: the repository is archived. Recovery cannot write to it. Decision: unarchive or move the work?', recommendation: 'Unarchive the test repository and retry.', options: ['Unarchive and retry', 'Cancel the work'], retryOptions: ['Unarchive and retry'] }
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'ask_question', question)).toMatchObject({ ok: true })
    expect((await needsYou()).find(i => i.id === stop.sessionId)).toMatchObject({ question: expect.objectContaining({ text: question.question, recommendation: question.recommendation }) })
    runner.send({ type: 'run.events', runId: pm.runId, leaseEpoch: pm.leaseEpoch, events: [{ type: 'message', text: 'Waiting for your recovery decision.' }] })
    runner.send({ type: 'run.ended', runId: pm.runId, leaseEpoch: pm.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => (await turnState(pm.runId)).state).toBe('ended')
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text: 'Unarchive and retry' })).status).toBe(201)
    await t.orchestrator.scheduler.schedule()
    expect((await runner.next('run.assign', m => m.job.taskId === task.id)).job.role).toBe('developer')
  })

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

  it('gives a cap with no run one triage, showing it unless a run is dispatched', async () => {
    const { project, task } = await capped()
    expect((await row(task.id)).retryStop).toMatchObject({ runId: null, capped: true, sessionId: null })
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'failed' }])
    // Juno is paused in Reins: the triage turn waits, holding its prompt
    expect((await t.request('PATCH', '/api/reins/agent', { paused: true })).status).toBe(200)
    await t.orchestrator.scheduler.schedule()
    const { sessionId } = (await row(task.id)).retryStop!
    expect(await triageTurns(sessionId!)).toMatchObject([{ state: 'queued', runnerId: null }])
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'failed' }])
    expect((await t.request('PATCH', '/api/reins/agent', { paused: false })).status).toBe(200)
    const pm = await runner.nextTurn(m => m.planSessionId === sessionId)
    expect(await mine(project.id)).toEqual([])
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'The base branch was force-pushed.' })).toMatchObject({ ok: true })
    await finishPm(pm)
    for (let i = 0; i < 2; i++) await t.orchestrator.scheduler.schedule()
    expect(await t.db.select().from(runs).where(eq(runs.taskId, task.id))).toEqual([])
    expect(await triageTurns(sessionId!)).toHaveLength(1)
    expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'failed', body: expect.stringContaining('The base branch was force-pushed.') }])
  })

  // Reins always has its agent now (D36): these stops end before any triage starts
  describe('before triage', () => {
    const withoutPm = <T>(work: () => Promise<T>) => work()

    it('keeps a stop visible and releases it on human input', async () => withoutPm(async () => {
      const project = await t.createProject()
      const task = await t.createTask(project.slug)
      await t.db.update(tasks).set({ status: 'in_progress', statusReason: null, retryStop: { runId: null, target: null, human: 'earlier', status: 'in_progress', capped: false, sessionId: null } }).where(eq(tasks.id, task.id))
      expect(await mine(project.id)).toMatchObject([{ id: task.id, type: 'stopped' }])
      await t.orchestrator.scheduler.schedule()
      expect((await row(task.id)).retryStop).toBeNull()
    }))

    it('releases a stop on a target change', async () => withoutPm(async () => {
      const project = await t.createProject()
      const task = await t.createTask(project.slug)
      t.github.setBranch(project.repository, project.defaultBranch, 'new-target')
      await t.db.update(tasks).set({ status: 'in_progress', retryStop: { runId: null, target: 'old-target', human: await humanInput(t.db, task.id), status: 'in_progress', capped: false, sessionId: null } }).where(eq(tasks.id, task.id))
      await t.orchestrator.scheduler.schedule()
      expect((await row(task.id)).retryStop).toBeNull()
    }))

    it('drops a stop a human already resolved, queuing no triage', async () => withoutPm(async () => {
      const { project, task } = await capped()
      await t.db.update(tasks).set({ status: 'ready', statusReason: null }).where(eq(tasks.id, task.id))
      await t.orchestrator.scheduler.schedule()
      expect((await row(task.id)).retryStop).toBeNull()
      expect(await mine(project.id)).toEqual([])
    }))
  })

  it('resolves a cap only after an explicitly authorized pending retry choice', async () => {
    const { task, job } = await assigned(1)
    await fail(job)
    const stop = (await row(task.id)).retryStop!
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'ask_question', { question: 'Blocked by exhausted recovery. Retry after the repair?', options: ['Retry', 'Leave stopped'], retryOptions: ['Retry'] })).toMatchObject({ ok: true })
    await finishPm(pm)
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text: 'Retry' })).status).toBe(201)
    await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', failedRuns: 0, retryStop: null })
    expect((await runner.next('run.assign', m => m.job.taskId === task.id)).job.role).toBe('developer')
  })

  it.each(['Leave stopped', 'Why did it fail?'])('keeps capped work stopped when the human says %s', async (text) => {
    const { task, job } = await assigned(1)
    await fail(job)
    const stop = (await row(task.id)).retryStop!
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'ask_question', { question: 'Blocked by exhausted recovery. Decision: retry or leave stopped?', recommendation: 'Retry', options: ['Retry', 'Leave stopped'], retryOptions: ['Retry'] })).toMatchObject({ ok: true })
    await finishPm(pm)
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text })).status).toBe(201)
    await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { runId: job.runId } })
    expect((await t.db.select().from(runs).where(eq(runs.taskId, task.id))).filter(r => r.role === 'developer')).toHaveLength(1)
    const continuation = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect((await mine(task.projectId))).toMatchObject([{ id: task.id, type: 'failed' }])
    await finishPm(continuation)
    expect((await mine(task.projectId))).toMatchObject([{ id: task.id, type: 'failed' }])
    // A matching word after the pending question has been answered is not authorization.
    expect((await t.request('POST', `/api/reins/sessions/${stop.sessionId}/messages`, { text: 'Retry' })).status).toBe(201)
    expect((await row(task.id)).status).toBe('failed')
  })

  it.each(['capped', 'stuck'] as const)('returns unresolved %s work to Needs you after comment-only triage', async (kind) => {
    const { task, job } = await assigned(1)
    if (kind === 'capped') await fail(job)
    else {
      expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Need a format decision', summary: 'CSV or JSON?' })).toMatchObject({ ok: true })
      await t.orchestrator.scheduler.schedule()
    }
    const stop = (await row(task.id)).retryStop!
    if (kind === 'capped') {
      const transitions = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.taskId, task.id)).orderBy(asc(schema.auditLog.id))
      const entered = transitions.find(entry => entry.action === 'task.transition' && (entry.detail as { to?: string }).to === 'failed')!
      await t.db.insert(schema.inboxMessages).values({ arrival: `${task.id}:failed:audit-${entered.id}`, message: 'No findings were recorded.' }).onConflictDoUpdate({ target: schema.inboxMessages.arrival, set: { message: 'No findings were recorded.' } })
    }
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    const findings = 'The parser supports both formats. Resolve the format requirement before another attempt.'
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'add_comment', { taskRef: task.ref, body: findings })).toMatchObject({ ok: true })
    expect((await mine(task.projectId))).toEqual([])
    await finishPm(pm)
    for (let i = 0; i < 2; i++) {
      await t.orchestrator.scheduler.schedule()
      const items = await mine(task.projectId)
      expect(items).toMatchObject([{ id: task.id, taskId: task.id, type: kind === 'capped' ? 'failed' : 'question', body: expect.stringContaining(findings) }])
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ message: expect.stringContaining('The parser supports both formats') })
    }
    expect(await triageTurns(stop.sessionId!)).toHaveLength(1)
  })

  it('keeps a pending follow-up plan actionable instead of duplicating its capped task', async () => {
    const { task, job } = await assigned(1)
    await fail(job)
    const stop = (await row(task.id)).retryStop!
    const pm = await runner.nextTurn(m => m.planSessionId === stop.sessionId)
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'propose_plan', { title: 'Repair the parser', summary: 'Fix the implementation before retrying.', tasks: [{ key: 'parser', title: 'Repair the parser', type: 'bug', description: 'Read the configured target branch.', acceptanceCriteria: ['Reads the configured target branch.'] }] })).toMatchObject({ ok: true })
    await finishPm(pm)
    const items = await mine(task.projectId)
    expect(items).toMatchObject([{ id: stop.sessionId, type: 'plan_thread', status: 'needs_approval' }])
    expect(items).toHaveLength(1)
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { runId: job.runId } })
  })

  it('does not triage historic capped tasks just because the scheduler starts', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status: 'failed', statusReason: 'Failed-run cap reached (3)', failedRuns: 3 }).where(eq(tasks.id, task.id))
    await t.orchestrator.scheduler.schedule()
    expect((await row(task.id)).retryStop).toBeNull()
    expect(await t.db.select().from(runs).where(eq(runs.taskId, task.id))).toEqual([])
    expect((await mine(project.id))).toMatchObject([{ id: task.id, type: 'failed' }])
  })

  it('records a new cap reached by a reconnected exit and triages it once', async () => {
    const { project, task, job } = await assigned(1)
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    await t.db.update(runs).set({ state: 'interrupted', endedAt: t.clock.now, error: STOP.runnerRestarted }).where(eq(runs.id, job.runId))
    await t.db.update(tasks).set({ leaseRunId: null, leaseRole: null, leaseExpiresAt: null, leaseHeartbeatAt: null }).where(eq(tasks.id, task.id))
    await t.orchestrator.onRunMessage({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null }, 'recovery')
    await t.orchestrator.scheduler.schedule()
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { capped: true, sessionId: expect.any(String) } })
    const { sessionId } = (await row(task.id)).retryStop!
    await t.orchestrator.scheduler.schedule()
    expect(await triageTurns(sessionId!)).toHaveLength(1)
  })

  it('backs off unchanged-target polling while human task input remains immediate', async () => {
    const { task, project } = await stopped()
    await t.orchestrator.scheduler.schedule()
    const polls = () => t.github.calls.filter(call => call.method === 'branchHead' && call.args[0] === project.repository).length
    const before = polls()
    for (let i = 0; i < 5; i++) await t.orchestrator.scheduler.schedule()
    expect(polls()).toBe(before)
    t.clock.now = new Date(t.clock.now.getTime() + 61_000)
    await t.orchestrator.scheduler.schedule()
    expect(polls()).toBe(before + 1)
    t.clock.now = new Date(t.clock.now.getTime() + 61_000)
    await t.orchestrator.scheduler.schedule()
    expect(polls()).toBe(before + 1)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Use the alternative implementation.' })
    await t.orchestrator.scheduler.schedule()
    expect((await row(task.id)).retryStop).toBeNull()
  })

  it('releases repetition on new human task input and starts a fresh streak', async () => {
    const { task, project } = await stopped()
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Use the documented alternative implementation.' })
    await t.orchestrator.scheduler.schedule()
    const resumed = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    expect(resumed.role).toBe('developer')
    expect((await row(task.id)).retryStop).toBeNull()
    await t.request('PATCH', `/api/projects/${project.slug}`, { failedRunCap: 6 })
    await fail(resumed)
    expect((await row(task.id)).retryStop).toBeNull()
  })

  it('does not mistake a changed head or input during a run for repetition', async () => {
    const { task, project, job } = await assigned(6)
    await fail(job, 'changed-head')
    const second = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    await fail(second)
    expect((await row(task.id)).retryStop).toBeNull()
    const third = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'New information while the run is active.' })
    await fail(third)
    expect((await row(task.id)).retryStop).toBeNull()
  })

  it('measures a kept local commit from the runner checkout rather than the remote branch', async () => {
    const { task, job } = await assigned(6)
    await fail(job, 'local-progress')
    for (let attempt = 0; attempt < 2; attempt++) {
      const next = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
      runner.send({ type: 'run.started', runId: next.runId, leaseEpoch: next.leaseEpoch, agentSessionId: 'local-session', initialHeadSha: 'local-progress' })
      await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, next.runId)))[0]!.retryContext?.head).toBe('local-progress')
      await fail(next, 'local-progress')
      expect(Boolean((await row(task.id)).retryStop)).toBe(attempt === 1)
    }
  })

  it('routes a developer stuck report to PM before asking the human', async () => {
    const { task, job } = await assigned()
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Diagnosed the parser', summary: 'The parser reads the wrong field; implementation follow-up needed.' })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    const taskRow = await row(task.id)
    expect(taskRow).toMatchObject({ status: 'blocked', retryStop: { sessionId: expect.any(String) } })
    const pm = await runner.nextTurn(m => m.planSessionId === taskRow.retryStop!.sessionId)
    expect(pm.prompt).toContain(task.ref)
    expect((await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox).needsYou.some(i => i.taskId === task.id)).toBe(false)
  })

  it('puts a stuck task back to work once the PM answers its question', async () => {
    const { task, job } = await assigned()
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Which format?', summary: 'CSV or JSON?' })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    const stopped = await row(task.id)
    const pm = await runner.nextTurn(m => m.planSessionId === stopped.retryStop!.sessionId)
    runner.send({ type: 'run.started', runId: pm.runId, leaseEpoch: pm.leaseEpoch, agentSessionId: 'triage' })
    expect(await runner.call(pm.runId, pm.leaseEpoch, 'act_on_inbox', { taskRef: task.ref, action: 'clarify', text: 'Use JSON' })).toMatchObject({ ok: true, result: { status: 'in_progress' } })
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', retryStop: null })
    await t.orchestrator.scheduler.schedule()
    await runner.next('run.assign', m => m.job.taskId === task.id && m.job.runId !== job.runId)
    expect(await row(task.id)).toMatchObject({ status: 'in_progress', leaseRunId: expect.any(String), retryStop: null })
  })

  it('triages the failed-run cap exactly once even without a known head', async () => {
    const { task, project, job } = await assigned(1)
    await fail(job, 'new-head')
    expect(await row(task.id)).toMatchObject({ status: 'failed', failedRuns: 1, retryStop: { capped: true, sessionId: expect.any(String) } })
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Looking at this failure.' })
    t.github.setBranch(project.repository, 'main', 'changed-at-cap')
    await t.orchestrator.scheduler.schedule()
    await t.orchestrator.scheduler.schedule()
    const stop = await row(task.id)
    expect(stop.status).toBe('failed')
    expect(await triageTurns(stop.retryStop!.sessionId!)).toHaveLength(1)
  })

  it('also stops ordinary process failures when both unchanged heads are known', async () => {
    const { task, job } = await assigned(6)
    let current = job
    for (let attempt = 0; attempt < 2; attempt++) {
      runner.send({ type: 'run.ended', runId: current.runId, leaseEpoch: current.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: 'target-tip' })
      await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, current.runId)))[0]!.state).toBe('failed')
      await t.orchestrator.scheduler.schedule()
      if (!attempt) current = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    }
    expect((await row(task.id)).retryStop).toMatchObject({ sessionId: expect.any(String), capped: false })
  })

  it.each(['rate_limited', 'stopped', 'error'] as const)('%s breaks the no-progress streak without bypassing recovery', async (kind) => {
    const { task, job } = await assigned(6)
    await fail(job)
    const next = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    const exit = kind === 'rate_limited' ? { kind, resetsAt: new Date(t.clock.now.getTime() - 1000).toISOString() } : kind === 'error' ? { kind, message: 'Connection dropped' } : { kind }
    runner.send({ type: 'run.ended', runId: next.runId, leaseEpoch: next.leaseEpoch, exit, headSha: 'target-tip' })
    await expect.poll(async () => (await t.db.select().from(runs).where(eq(runs.id, next.runId)))[0]!.state).not.toBe('queued')
    await t.orchestrator.scheduler.schedule()
    const third = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    await fail(third)
    expect((await row(task.id)).retryStop).toBeNull()
    expect((await runner.next('run.assign', m => m.job.taskId === task.id)).job.role).toBe('developer')
  })
})
