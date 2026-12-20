import type { PlanSessionDetail, Project, RunEvent, RunJob, RunnerCapacity, RunnerStatus, Task } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, turnJob, type TurnJob } from './fake-runner.ts'

const { agents, runs, tasks } = schema

// Real sockets and database: which runner a job goes to follows its slots,
// roles, runtimes and the runner its task or Plan session last ran on.
describe('runner capacity, runtimes and roles', () => {
  let t: TestApp
  const connections: FakeRunner[] = []
  async function connect(id: string, capacity: Partial<RunnerCapacity> = {}) {
    const runner = await FakeRunner.connect(t.server!.url, [], id, capacity)
    connections.push(runner)
    return runner
  }
  afterEach(async () => {
    for (const r of connections.splice(0)) r.close()
    await t?.close()
  })

  async function readyTask(project: Project, input: Parameters<TestApp['createTask']>[1] = {}): Promise<Task> {
    const task = await t.createTask(project.slug, input)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })).status).toBe(200)
    return t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}`).then(r => r.json()) as Promise<Task>
  }

  // Any scheduling pass has finished, and each runner has received all it was
  // sent: a job's answer comes back on the same socket, after them
  async function delivered(...ids: string[]) {
    await t.orchestrator.scheduler.idle
    for (const id of ids) await t.runner.requestOn(id, { kind: 'detect_clis' })
  }

  const assigns = (runner: FakeRunner) => runner.received.filter(m => m.type === 'run.assign')
  const taskRow = async (id: string) => (await t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!
  const runRow = async (runId: string) => (await t.db.select().from(runs).where(eq(runs.id, runId)))[0]!
  const transcript = async (runId: string) => t.request('GET', `/api/runs/${runId}/transcript`).then(r => r.json()) as Promise<RunEvent[]>

  // Whichever of the runners got the matching assignment, taken off the wire
  async function assignedOn(runners: FakeRunner[], match: (job: RunJob) => boolean) {
    const found = await vi.waitFor(() => {
      for (const runner of runners) {
        const message = runner.received.find(m => m.type === 'run.assign' && match(m.job))
        if (message?.type === 'run.assign') return [runner, message] as const
      }
      throw new Error('Not assigned yet')
    }, { timeout: 5000 })
    found[0].received.splice(found[0].received.indexOf(found[1]), 1)
    return [found[0], found[1].job] as const
  }

  async function started(runner: FakeRunner, job: RunJob, agentSessionId: string) {
    runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId })
    await vi.waitFor(async () => expect((await t.db.select().from(runs).where(eq(runs.id, job.runId)))[0]!.agentSessionId).toBe(agentSessionId), { timeout: 5000 })
  }

  // The developer pushes and reports; the reviewer requests changes
  async function changesRequested(project: Project, task: Task, developer: FakeRunner, job: RunJob, reviewers: FakeRunner[], beforeVerdict = async () => {}) {
    t.github.setBranch(project.repository, job.branch!, 'abc123')
    for (const criterion of task.acceptanceCriteria) {
      await developer.call(job.runId, job.leaseEpoch, 'attach_evidence', {
        criterionId: criterion.id, kind: 'screenshot', note: 'the page', fileName: 'shot.png', contentType: 'image/png', dataBase64: Buffer.from('png').toString('base64')
      })
    }
    expect(await developer.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'pr_opened', note: 'Implemented the error message', summary: 'Implemented', headSha: 'abc123' })).toMatchObject({ ok: true })
    await developer.next('run.stop', m => m.runId === job.runId)
    developer.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'stopped' }, headSha: 'abc123' })
    const [runner, review] = await assignedOn(reviewers, j => j.role === 'reviewer' && j.taskId === task.id)
    await beforeVerdict()
    expect(await runner.call(review.runId, review.leaseEpoch, 'report_outcome', {
      outcome: 'changes_requested', summary: 'The error message is missing', criteria: [{ criterionId: task.acceptanceCriteria[0]!.id, met: false, note: 'No message shown' }]
    })).toMatchObject({ ok: true })
    runner.send({ type: 'run.ended', runId: review.runId, leaseEpoch: review.leaseEpoch, exit: { kind: 'stopped' }, headSha: null })
  }

  it('fills each runner\'s slots and leaves the next Ready task unclaimed until one frees up', async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(agents).set({ concurrency: 10 }).where(eq(agents.role, 'developer'))
    const a = await connect('A', { slots: 1 })
    const b = await connect('B', { slots: 2 })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const ready = [await readyTask(project), await readyTask(project), await readyTask(project)]
    await t.orchestrator.scheduler.schedule()
    await vi.waitFor(() => expect(assigns(a).length + assigns(b).length).toBe(3), { timeout: 5000 })
    expect(assigns(a)).toHaveLength(1)
    expect(assigns(b)).toHaveLength(2)
    // The runner list counts each runner's slots in use, live
    const slots = async () => ((await t.request('GET', '/api/runner').then(r => r.json())) as RunnerStatus).runners.map(r => [r.id, r.slotsInUse, r.slots])
    await vi.waitFor(async () => expect(await slots()).toEqual([['A', 1, 1], ['B', 2, 2]]), { timeout: 5000 })
    expect(t.events.filter(e => e.type === 'runner.status').at(-1)).toMatchObject({ status: { runners: [{ id: 'A', slotsInUse: 1 }, { id: 'B', slotsInUse: 2 }] } })

    const fourth = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    await delivered('A', 'B')
    expect(assigns(a).length + assigns(b).length).toBe(3)
    expect(await taskRow(fourth.id)).toMatchObject({ status: 'ready', leaseRunId: null })

    // A stuck worker first hands its free slot to PM triage, then the fourth task.
    const [first] = assigns(b) as Extract<typeof b.received[number], { type: 'run.assign' }>[]
    const job = first!.job
    expect(await b.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'stuck', note: 'Need a decision on error copy', summary: 'Which error copy?' })).toMatchObject({ ok: true })
    b.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'stopped' }, headSha: null })
    const triage = await b.nextTurn()
    b.send({ type: 'run.events', runId: triage.runId, leaseEpoch: triage.leaseEpoch, events: [{ type: 'message', text: 'Implementation diagnosis recorded; no human decision needed.' }] })
    b.send({ type: 'run.ended', runId: triage.runId, leaseEpoch: triage.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    const next = await b.next('run.assign', m => m.job.taskId === fourth.id)
    expect(next.job.role).toBe('developer')
    expect(await taskRow(fourth.id)).toMatchObject({ status: 'in_progress', leaseRunId: next.job.runId })
    expect(ready.map(r => r.id)).not.toContain(fourth.id)
    expect((await t.db.select().from(runs).where(eq(runs.id, next.job.runId)))[0]!.runnerId).toBe('B')
    expect(await t.request('GET', `/api/runs/${next.job.runId}`).then(r => r.json())).toMatchObject({ runnerId: 'B', runnerName: 'B' })
    await vi.waitFor(async () => expect(await slots()).toEqual([['A', 1, 1], ['B', 2, 2]]), { timeout: 5000 })
  }, 60000)

  it('sends PM turns and design runs only to runners that take those roles', async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(agents).set({ concurrency: 10 }).where(eq(agents.role, 'developer'))
    const a = await connect('A', { roles: ['developer', 'reviewer'] })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })

    // Only A is online: the Plan turn and the design run wait
    const created = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan a login feature' })).json() as PlanSessionDetail
    const design = await readyTask(project, { type: 'design', title: 'Login screen' })
    await t.orchestrator.scheduler.schedule()
    await delivered('A')
    expect(assigns(a)).toHaveLength(0)
    expect(await taskRow(design.id)).toMatchObject({ status: 'ready', leaseRunId: null })
    // Juno's turn is Reins' (D36), held until a runner takes `pm`
    const [turn] = await t.db.select().from(schema.turns).where(eq(schema.turns.conversationId, created.id))
    expect(turn).toMatchObject({ state: 'queued', runnerId: null })
    expect(a.received.filter(m => m.type === 'agent.start')).toHaveLength(0)

    // B takes every role: Plan carries on there, and so does the design
    const b = await connect('B')
    const pm = await b.nextTurn()
    expect(pm.planSessionId).toBe(created.id)
    const developer = await b.next('run.assign', m => m.job.taskId === design.id)
    expect(developer.job.taskType).toBe('design')

    // A build task still goes to A
    const build = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    await vi.waitFor(() => expect(assigns(a).map(m => m.type === 'run.assign' && m.job.taskId)).toEqual([build.id]), { timeout: 5000 })
    expect(assigns(a).every(m => m.type === 'run.assign' && m.job.role === 'developer' && m.job.taskType !== 'design')).toBe(true)
  }, 60000)

  it('claims waiting work on sign-in and keeps only the running job on sign-out', async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(agents).set({ runtime: 'claude-code', concurrency: 2 }).where(eq(agents.role, 'developer'))
    const runner = await connect('A', { slots: 2, runtimes: ['codex'] })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const task = await readyTask(project)
    await delivered('A')
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready', leaseRunId: null })

    runner.send({ type: 'runner.capacity', runtimes: ['codex', 'claude-code'] })
    const job = (await runner.next('run.assign', m => m.job.taskId === task.id)).job
    expect(job.runtime).toBe('claude-code')
    await started(runner, job, 'live-session')

    runner.send({ type: 'runner.capacity', runtimes: ['codex'] })
    await vi.waitFor(() => expect(t.runner.pick('claude-code')).toBeNull())
    const next = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    await delivered('A')
    expect(await taskRow(next.id)).toMatchObject({ status: 'ready', leaseRunId: null })
    expect(await runRow(job.runId)).toMatchObject({ state: 'running', runnerId: 'A' })
    expect(runner.received.some(m => m.type === 'run.stop')).toBe(false)
  }, 60000)

  it('sends a codex run only to a runner signed in to codex', async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(agents).set({ runtime: 'codex', model: 'custom' }).where(eq(agents.role, 'developer'))
    const a = await connect('A', { runtimes: ['claude-code'] })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const task = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    await delivered('A')
    expect(assigns(a)).toHaveLength(0)
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready', leaseRunId: null })

    const b = await connect('B', { runtimes: ['claude-code', 'codex'] })
    const job = (await b.next('run.assign', m => m.job.taskId === task.id)).job
    expect(job.runtime).toBe('codex')
    expect(job.model).toBe('custom')
    expect(assigns(a)).toHaveLength(0)
  }, 60000)

  it('resumes a developer revision on the runner that ran the previous run', async () => {
    t = await createTestApp('pglite', { listen: true })
    const a = await connect('A', { slots: 1 })
    const b = await connect('B', { slots: 1 })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const task = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    const [developer, first] = await assignedOn([a, b], j => j.taskId === task.id)
    await started(developer, first, 'session-1')
    await changesRequested(project, task, developer, first, [a, b])

    const revision = (await developer.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    expect(revision.agentSessionId).toBe('session-1')
    expect(revision.prompt).toContain('No message shown')
    expect(revision.fallbackPrompt).toContain('No message shown')
    const other = developer === a ? b : a
    expect(assigns(other).some(m => m.type === 'run.assign' && m.job.role === 'developer')).toBe(false)
    expect(await runRow(revision.runId)).toMatchObject({ sessionStart: 'resumed_warm' })
  }, 60000)

  it.each([
    ['a developer revision starts fresh with the feedback and the diff', { rebaseOnly: false }],
    ['a rebase-only round keeps its session', { rebaseOnly: true }],
    ['a run after a usage limit keeps its session and its uncommitted work', { rebaseOnly: false, limited: true }]
  ])('once the cache has expired, %s', async (_, { limited, ...round }: { rebaseOnly: boolean, limited?: boolean }) => {
    t = await createTestApp('pglite', { listen: true })
    const a = await connect('A', { slots: 2 })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const task = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    const [developer, first] = await assignedOn([a], j => j.taskId === task.id)
    await started(developer, first, 'session-1')
    const compare = vi.spyOn(t.github, 'compare').mockResolvedValue({ mergeBase: 'base', files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, sha: 's', patch: '+const a = 1' }] })
    const developers = eq(schema.agents.role, 'developer')
    await changesRequested(project, task, developer, first, [a], async () => {
      await t.db.update(schema.agents).set({ paused: true }).where(developers)
      await t.db.update(runs).set({ endedAt: new Date(t.clock.now.getTime() - 60 * 60 * 1000) }).where(eq(runs.id, first.runId))
    })
    await t.db.update(schema.tasks).set(round).where(eq(schema.tasks.id, task.id))
    if (limited) await t.db.update(runs).set({ outcome: 'rate_limited' }).where(eq(runs.id, first.runId))
    await t.db.update(schema.agents).set({ paused: false }).where(developers)
    await t.orchestrator.scheduler.schedule()
    const revision = (await developer.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    compare.mockRestore()
    if (round.rebaseOnly || limited) {
      expect(revision.agentSessionId).toBe('session-1')
      expect(await runRow(revision.runId)).toMatchObject({ sessionStart: 'resumed_cold' })
      return
    }
    expect(revision.agentSessionId).toBeNull()
    expect(revision.fallbackPrompt).toBeNull()
    expect(revision.prompt).toContain('No message shown')
    expect(revision.prompt).toContain('+const a = 1')
    expect(await runRow(revision.runId)).toMatchObject({ sessionStart: 'fresh' })
  }, 60000)

  it('records a run whose resume failed as fresh', async () => {
    t = await createTestApp('pglite', { listen: true })
    const a = await connect('A', { slots: 2 })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const task = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    const [developer, first] = await assignedOn([a], j => j.taskId === task.id)
    await started(developer, first, 'session-1')
    await changesRequested(project, task, developer, first, [a])
    const revision = (await developer.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    expect(await runRow(revision.runId)).toMatchObject({ sessionStart: 'resumed_warm' })
    developer.send({ type: 'run.started', runId: revision.runId, leaseEpoch: revision.leaseEpoch, agentSessionId: 'session-2', resumeFailed: true })
    await vi.waitFor(async () => expect(await runRow(revision.runId)).toMatchObject({ sessionStart: 'fresh' }), { timeout: 5000 })
  }, 60000)

  it('starts a revision fresh from the pushed branch on another runner when the previous one is offline', async () => {
    t = await createTestApp('pglite', { listen: true })
    const a = await connect('A', { roles: ['developer'] })
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const task = await readyTask(project)
    await t.orchestrator.scheduler.schedule()
    const first = (await a.next('run.assign', m => m.job.taskId === task.id)).job
    await started(a, first, 'session-1')
    // The reviewer runs on B, then A goes away before the revision
    const b = await connect('B', { roles: ['reviewer'] })
    await changesRequested(project, task, a, first, [b], async () => {
      a.close()
      await vi.waitFor(() => expect(t.runner.isOnline('A')).toBe(false), { timeout: 5000 })
    })
    const c = await connect('C', { roles: ['developer'] })

    const revision = (await c.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    expect(revision).toMatchObject({ agentSessionId: null, fallbackPrompt: null, branch: first.branch })
    expect(revision.prompt).toContain('No message shown')
    expect(await transcript(revision.runId)).toContainEqual({ type: 'system', text: expect.stringContaining(first.branch!) })
  }, 60000)

  it('keeps a Plan session\'s turns on the runner of its first turn while it is online', async () => {
    t = await createTestApp('pglite', { listen: true })
    const a = await connect('A')
    const b = await connect('B')
    const project = await t.createProject({ repository: 'cormacrw/test-app' })
    const created = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan a login feature' })).json() as PlanSessionDetail
    // Whichever runner Reins placed the first turn on (D36)
    const placed = await vi.waitFor(() => {
      for (const runner of [a, b]) {
        const start = runner.received.find(m => m.type === 'agent.start')
        if (start?.type === 'agent.start') return [runner, turnJob(start)] as const
      }
      throw new Error('Not placed yet')
    }, { timeout: 5000 })
    const [home, firstTurn] = placed
    home.received.splice(home.received.indexOf(firstTurn.start), 1)
    const away = home === a ? b : a

    async function endTurn(runner: FakeRunner, job: TurnJob, sessionId: string) {
      runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: sessionId })
      runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: 'Noted.' }] })
      runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
      await vi.waitFor(async () => expect((await t.db.select().from(schema.turns).where(eq(schema.turns.id, job.runId)))[0]!.state).toBe('ended'), { timeout: 5000 })
    }
    await endTurn(home, firstTurn, 'pm-session')
    // Both runners are free; each follow-up still goes to the first turn's runner
    for (const text of ['Add a remember-me box', 'And a forgot-password link']) {
      expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text })).status).toBe(201)
      const turn = await home.nextTurn(m => m.planSessionId === created.id)
      expect(turn.agentSessionId).toBe('pm-session')
      await endTurn(home, turn, 'pm-session')
    }
    expect(assigns(away)).toHaveLength(0)
    expect(away.received.filter(m => m.type === 'agent.start')).toHaveLength(0)

    // Its runner goes away: the next turn cold-starts elsewhere from the saved conversation
    home.close()
    await vi.waitFor(() => expect(t.runner.isOnline(home === a ? 'A' : 'B')).toBe(false), { timeout: 5000 })
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'One more thing' })).status).toBe(201)
    const moved = await away.nextTurn()
    expect(moved).toMatchObject({ agentSessionId: null, fallbackPrompt: null })
    expect(moved.prompt).toContain('One more thing')
  }, 60000)
})
