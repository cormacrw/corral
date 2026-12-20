import { databaseFixture } from '@corral/db/testing'
import type { Attachment, Comment, DraftSession, Delivery, DeliveryDetail, Plan, PlanSession, PlanSessionDetail, Task } from '@corral/contracts'
import { richTextToMarkdown } from '@corral/core'
import { schema } from '@corral/db'
import { and, desc, eq, inArray, isNull, ne, isNotNull } from 'drizzle-orm'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

const { agents, deliveries, runs, tasks, turns } = schema

// The PM over the runner protocol (D9), with a fake runner playing the PM
describe('plan sessions', () => {
  let t: TestApp
  let runner: FakeRunner

  databaseFixture('postgres', async () => {
    t = await createTestApp('postgres', { listen: true })
    await t.db.update(agents).set({ concurrency: 50 }).where(ne(agents.role, 'pm'))
    runner = await FakeRunner.connect(t.server!.url)
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  // Every test works in its own project. Pausing them all here, even after a
  // failure, keeps a test's leftovers out of the next test's scheduler passes.
  afterEach(async () => {
    await t?.db.update(schema.projects).set({ paused: true })
  })

  const plan = (tasksIn: Partial<{ key: string, ref: string, parent: string, title: string, type: string, description: string, acceptanceCriteria: string[], dependsOn: string[], priority: string, humanReview: boolean, design: { taskRef: string, version: number, screens: string[] } }>[]) => ({
    title: 'Login',
    summary: 'Email and password login',
    tasks: tasksIn.map((task, i) => ({
      key: `t${i + 1}`,
      title: `Task ${i + 1}`,
      description: 'Build it',
      type: 'task',
      acceptanceCriteria: ['It works'],
      dependsOn: [],
      ...task
    }))
  })

  // The PM finishes a turn: streams a reply and exits cleanly
  async function endTurn(job: TurnJob, reply: string, code = 0) {
    const before = t.events.length
    runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: reply }] })
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code }, headSha: null })
    await vi.waitFor(() => {
      expect(t.events.slice(before).find(e => e.type === 'plan.session' && e.session.id === job.planSessionId && e.session.activeRunId === null)).toBeDefined()
    }, { timeout: 5000 })
  }

  async function session(id: string): Promise<PlanSessionDetail> {
    return t.request('GET', `/api/reins/sessions/${id}`).then(r => r.json()) as Promise<PlanSessionDetail>
  }

  it('proposes human checks, preserves them on approval, and lets the human toggle them without replacing IDs', async () => {
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan device playback' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    // The conversation names its live turn, a Reins turn (D36)
    expect(await session(created.id)).toMatchObject({ activeRunId: job.runId, projectId: project.id })
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', {
      title: 'Device playback', tasks: [{ key: 'playback', title: 'Playback', description: 'Support playback', type: 'task', acceptanceCriteria: [{ text: 'Works on a real iPhone', checkedByHuman: true }, 'Shows playback controls'] }]
    })).toMatchObject({ ok: true })
    const detail = await session(created.id)
    const proposed = detail.plans[0]!
    const res = await t.request('POST', `/api/reins/plans/${proposed.id}/approve`, { to: 'backlog' })
    expect(res.status).toBe(200)
    const [row] = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))
    const path = `/api/projects/${project.slug}/tasks/${row!.number}`
    const task = await t.request('GET', path).then(r => r.json()) as Task
    expect(task.acceptanceCriteria[0]).toMatchObject({ text: 'Works on a real iPhone', checkedByHuman: true })
    const changed = await t.request('PATCH', path, { acceptanceCriteria: task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text, checkedByHuman: false })) }).then(r => r.json()) as Task
    expect(changed.acceptanceCriteria[0]).toMatchObject({ id: task.acceptanceCriteria[0]!.id, checkedByHuman: false })
  })

  it.each(['draft', 'backlog'] as const)('preserves a human-set flag when re-proposing a %s with strings or omitted flags, and only a Draft takes an explicit false', async (status) => {
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    const start = async () => {
      const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan device playback' }).then(r => r.json()) as PlanSessionDetail
      return { id: created.id, job: await runner.nextTurn(m => m.planSessionId === created.id) }
    }
    let pm = await start()
    const propose = async (criteria: (string | { text: string, checkedByHuman?: boolean })[], ref?: string) => {
      expect(await runner.call(pm.job.runId, pm.job.leaseEpoch, 'propose_plan', {
        title: 'Device playback', tasks: [{ key: 'playback', ...(ref && { ref }), title: 'Playback', description: 'Support playback', type: 'task', acceptanceCriteria: criteria }]
      })).toMatchObject({ ok: true })
    }
    const approve = async () => {
      const plans = (await session(pm.id)).plans
      expect((await t.request('POST', `/api/reins/plans/${plans.at(-1)!.id}/approve`, { to: 'backlog' })).status).toBe(200)
      await endTurn(pm.job, 'Plan approved')
    }
    await propose(['Works on a real iPhone', 'Shows playback controls'])
    const [row] = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))
    const path = `/api/projects/${project.slug}/tasks/${row!.number}`
    const getTask = () => t.request('GET', path).then(r => r.json()) as Promise<Task>
    const original = await getTask()
    const criterion = original.acceptanceCriteria[0]!
    await t.request('PATCH', path, { acceptanceCriteria: original.acceptanceCriteria.map(c => ({ id: c.id, text: c.text, checkedByHuman: c.id === criterion.id })) })
    if (status === 'backlog') {
      await approve()
      pm = await start()
    }
    const ref = status === 'backlog' ? original.ref : undefined
    // Strings and objects with no flag must both retain the human's choice.
    for (const input of [criterion.text, { text: criterion.text }]) {
      await propose([input, 'Shows playback controls'], ref)
      if (status === 'backlog') {
        await approve()
        pm = await start()
      }
      expect((await getTask()).acceptanceCriteria[0]).toMatchObject({ id: criterion.id, checkedByHuman: true })
    }
    const clearing = [{ text: criterion.text, checkedByHuman: false }, 'Shows playback controls', 'Shows elapsed time']
    if (status === 'backlog') {
      // Lowering a gate on existing work takes update_task's card (D30)
      expect(await runner.call(pm.job.runId, pm.job.leaseEpoch, 'propose_plan', {
        title: 'Device playback', tasks: [{ key: 'playback', ref, title: 'Playback', description: 'Support playback', type: 'task', acceptanceCriteria: clearing }]
      })).toMatchObject({ ok: false, error: expect.stringContaining('update_task') })
      expect((await getTask()).acceptanceCriteria[0]).toMatchObject({ id: criterion.id, checkedByHuman: true })
      await endTurn(pm.job, 'Plan refused')
      return
    }
    await propose(clearing, ref)
    const changed = await getTask()
    expect(changed.acceptanceCriteria[0]).toMatchObject({ id: criterion.id, checkedByHuman: false })
    expect(changed.acceptanceCriteria[2]).toMatchObject({ text: 'Shows elapsed time', checkedByHuman: false })
    await endTurn(pm.job, 'Plan proposed')
  })

  it('stores current and legacy wire plans with the same content', async () => {
    const snapshots = []
    const base = plan([{}])
    const delivery = { title: 'Accounts', summary: 'Login feature' }
    for (const input of [
      { ...base, delivery },
      { ...base, deliveries: [{ key: 'main', ...delivery }], tasks: base.tasks.map(task => ({ ...task, delivery: 'main', priority: 'medium', humanReview: false })) }
    ]) {
      const project = await t.createProject()
      const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan login' })
      const created = await res.json() as PlanSessionDetail
      const job = await runner.nextTurn(m => m.repository === project.repository)
      expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', input)).toMatchObject({ ok: true })
      const stored = (await session(created.id)).plans[0]!
      const [task] = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))
      snapshots.push({ title: stored.title, summary: stored.summary, deliveries: stored.deliveries.map(e => ({ key: e.key, title: e.title })), task: { title: task!.title, description: task!.description, type: task!.type, priority: task!.priority, humanReview: task!.humanReview } })
      await endTurn(job, 'Plan proposed')
    }
    expect(snapshots[0]).toEqual(snapshots[1])
  })

  it('starts a session with a PM turn, records questions and plans, and approves the plan', async () => {
    const project = await t.createProject()
    const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan a login feature' })
    expect(res.status).toBe(201)
    const created = await res.json() as PlanSessionDetail
    expect(created).toMatchObject({ title: 'Plan a login feature', status: 'none', messages: [{ role: 'human', text: 'Plan a login feature' }] })
    expect(created.activeRunId).toBeNull()

    const job = await runner.nextTurn(m => m.repository === project.repository)
    expect(job).toMatchObject({ role: 'pm', runtime: 'claude-code', planSessionId: created.id, agentSessionId: null, repository: project.repository })
    expect(job.prompt).toContain('Plan a login feature')
    await t.runStarted(runner, job, 'claude-sess-1')

    // Tools the PM doesn't have aren't offered, and a call to one is refused
    expect(job.start.tools.map(tool => tool.name)).not.toContain('report_outcome')
    expect(await runner.call(job.runId, job.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'x' })).toMatchObject({ ok: false, error: expect.stringContaining('report_outcome') })

    const board = await runner.call(job.runId, job.leaseEpoch, 'list_tasks', {})
    expect(board).toMatchObject({ ok: true, result: { project: { prefix: project.prefix }, tasks: [] } })

    const question = await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Magic links too?' })
    expect(question).toMatchObject({ ok: true })
    expect((await session(created.id)).messages.at(-1)).toMatchObject({ role: 'pm', kind: 'question', text: 'Magic links too?' })
    expect((await session(created.id)).status).toBe('question')

    const bad = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ dependsOn: ['t2'] }, { dependsOn: ['t1'] }]))
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('cycle') })
    expect(await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))).toHaveLength(0)

    const good = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Login form' }, { title: 'Session cookie', dependsOn: ['t1'], humanReview: true }]))
    expect(good).toMatchObject({ ok: true, result: { version: 1, tasks: [{ key: 't1', change: 'added' }, { key: 't2', change: 'added' }] } })
    const detail = await session(created.id)
    expect(detail.status).toBe('needs_approval')
    expect(detail.plans).toHaveLength(1)
    const v1 = detail.plans[0]!
    expect(v1).toMatchObject({ version: 1, status: 'proposed', title: 'Login', tasks: [{ title: 'Login form', change: 'added', status: 'draft', priority: 'medium', humanReview: false }, { title: 'Session cookie', priority: 'medium', humanReview: true, dependsOn: [`${project.prefix}-1`] }] })
    expect(detail.messages.at(-1)).toMatchObject({ role: 'pm', planId: v1.id })
    // A plan without deliveries creates none, and its tasks have no delivery
    expect(v1).toMatchObject({ parentId: null, deliveries: [] })
    expect(await t.db.select().from(deliveries).where(and(eq(deliveries.projectId, project.id), isNotNull(deliveries.reviewMode)))).toEqual([])
    const rows = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id)).orderBy(tasks.number)
    expect(rows.map(r => [r.status, r.humanReview, r.parentId])).toEqual([['draft', false, null], ['draft', true, null]])
    // Drafts are seen only in the plan, not on the board or in the Backlog
    expect(await t.request('GET', `/api/projects/${project.slug}/tasks?view=all`).then(r => r.json())).toEqual([])

    await endTurn(job, 'I proposed two tasks. Shall I go ahead?')
    const ended = await session(created.id)
    expect(ended.messages.at(-1)).toMatchObject({ role: 'pm', kind: 'message', text: 'I proposed two tasks. Shall I go ahead?' })
    expect(ended.activeRunId).toBeNull()
    expect((await t.db.select().from(turns).where(eq(turns.id, job.runId)))[0]).toMatchObject({ state: 'ended', agentSessionId: 'claude-sess-1' })

    // The next turn resumes the CLI session, with a fallback that carries the record
    const next = await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Drop the cookie task, add logout' })
    expect(next.status).toBe(201)
    const second = await runner.nextTurn(m => m.runId !== job.runId)
    expect(second.agentSessionId).toBe('claude-sess-1')
    // The resumed session has the record: only the new message is sent
    expect(second.prompt).toContain('Drop the cookie task')
    expect(second.prompt).not.toContain('Plan a login feature')
    expect(second.fallbackPrompt).toContain('Plan a login feature')
    expect(second.fallbackPrompt).toContain('Magic links too?')

    const v2 = await runner.call(second.runId, second.leaseEpoch, 'propose_plan', plan([{ title: 'Login form', acceptanceCriteria: ['It works', 'Errors are shown'] }, { key: 't3', title: 'Logout', dependsOn: ['t1'] }]))
    expect(v2).toMatchObject({ ok: true, result: { version: 2, tasks: [{ key: 't1', change: 'changed' }, { key: 't3', change: 'added' }, { key: 't2', change: 'removed' }] } })
    const revised = await session(created.id)
    expect(revised.plans.map(p => [p.version, p.status])).toEqual([[1, 'superseded'], [2, 'proposed']])
    const latest = revised.plans[1]!
    expect(latest.tasks.map(x => [x.key, x.change, x.title])).toEqual([['t1', 'changed', 'Login form'], ['t3', 'added', 'Logout'], ['t2', 'removed', 't2']])
    const drafts = await Promise.all(latest.tasks.filter(x => x.ref).map(x => t.request('GET', `/api/tasks/${x.ref}`).then(r => r.json()) as Promise<Task>))
    expect(drafts.map(x => [x.title, x.status, x.acceptanceCriteria.length])).toEqual([['Login form', 'draft', 2], ['Logout', 'draft', 1]])
    await endTurn(second, 'Updated.')

    // Only a human approves; Add to board makes every Draft Ready
    const approved = await t.request('POST', `/api/reins/plans/${latest.id}/approve`)
    expect(approved.status).toBe(200)
    expect(await approved.json() as Plan).toMatchObject({ status: 'approved', tasks: [{ status: 'ready' }, { status: 'ready' }, { change: 'removed', status: null }] })
    expect((await session(created.id)).status).toBe('none')
    expect((await t.request('POST', `/api/reins/plans/${latest.id}/approve`)).status).toBe(409)
    const list = await t.request('GET', '/api/reins/sessions').then(r => r.json()) as PlanSession[]
    // Approving to the board closes the session
    expect(list.find(s => s.id === created.id)).toMatchObject({ status: 'none', closed: true })
    expect(t.events.findLast(e => e.type === 'plan.session' && e.session.id === created.id)).toMatchObject({ session: { closed: true } })
  })

  it('records a question\'s optional recommendation and options, and shows them in the PM\'s history', async () => {
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan exports' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    await t.runStarted(runner, job, 'claude-sess-q')

    // A plain question has neither
    expect(await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Who uses exports?' })).toMatchObject({ ok: true })
    expect((await session(created.id)).messages.at(-1)).toMatchObject({ kind: 'question', text: 'Who uses exports?', recommendation: null, options: null })

    // Invalid options are refused with a tool error, and nothing is recorded
    const count = (await session(created.id)).messages.length
    for (const [options, error] of [
      [['CSV'], 'Give 2–5 options'],
      [['a', 'b', 'c', 'd', 'e', 'f'], 'Give 2–5 options'],
      [['CSV', '  '], 'can’t be empty'],
      [['CSV', 'x'.repeat(121)], 'at most 120 characters'],
      ['CSV', 'options']
    ] as const) {
      expect(await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Which format?', options })).toMatchObject({ ok: false, error: expect.stringContaining(error) })
    }
    expect(await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Which format?', recommendation: '' })).toMatchObject({ ok: false, error: expect.stringContaining('recommendation') })
    expect((await session(created.id)).messages).toHaveLength(count)

    // With both, the GET and the plan.message event carry them
    const asked = await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Which format?', recommendation: 'CSV', options: ['CSV', ' Excel ', 'JSON'] })
    expect(asked).toMatchObject({ ok: true })
    const expected = { kind: 'question', text: 'Which format?', recommendation: 'CSV', options: ['CSV', 'Excel', 'JSON'] }
    expect((await session(created.id)).messages.at(-1)).toMatchObject(expected)
    expect(t.events.findLast(e => e.type === 'plan.message')).toMatchObject({ message: expected })
    // Recommendation alone works too
    expect(await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Daily?', recommendation: 'Yes' })).toMatchObject({ ok: true })
    expect((await session(created.id)).messages.at(-1)).toMatchObject({ text: 'Daily?', recommendation: 'Yes', options: null })
    await endTurn(job, 'Over to you.')

    // The next turn's history numbers the options, so "2" can be matched
    await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: '2' })
    const next = await runner.nextTurn(m => m.planSessionId === created.id && m.runId !== job.runId)
    expect(next.fallbackPrompt).toContain('Who uses exports?')
    expect(next.fallbackPrompt).toMatch(/Which format\?[\s\S]*1\. CSV\n2\. Excel\n3\. JSON[\s\S]*CSV/)
    expect(next.fallbackPrompt).toMatch(/Daily\?[\s\S]*Yes/)
    await endTurn(next, 'Excel it is.')
  })

  it('lets the PM read any task by ref, and names a ref that doesn\'t exist', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const [delivery] = await insertDeliveries(t.db, { projectId: project.id, title: 'Accounts', createdBy: t.actor }).returning()
    const base = await t.createTask(project.slug, { title: 'User table' })
    const task = await t.createTask(project.slug, {
      title: 'Add login',
      parentId: delivery!.id,
      dependsOn: [base.number],
      description: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Why' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Email and password' }] }] },
      acceptanceCriteria: ['Shows an error on a bad password', 'Remembers the session']
    })
    expect(task.status).toBe('backlog')
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Use argon2' })).status).toBe(201)

    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Refine ${task.ref}` })
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const read = await runner.call(job.runId, job.leaseEpoch, 'get_task', { taskRef: task.ref })
    expect(read).toMatchObject({
      ok: true,
      result: {
        ref: task.ref,
        title: 'Add login',
        description: '## Why\n\nEmail and password',
        status: 'backlog',
        delivery: { id: delivery!.id, title: 'Accounts' },
        dependsOn: [base.ref],
        acceptanceCriteria: [
          { id: task.acceptanceCriteria[0]!.id, text: 'Shows an error on a bad password' },
          { id: task.acceptanceCriteria[1]!.id, text: 'Remembers the session' }
        ],
        comments: [{ author: 'human', body: 'Use argon2' }],
        attachments: []
      }
    })

    const missing = `${project.prefix}-99`
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_task', { taskRef: missing })).toMatchObject({ ok: false, error: expect.stringContaining(missing) })
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_task', { taskRef: 'XYZ-1' })).toMatchObject({ ok: false, error: expect.stringContaining('XYZ-1') })
    await endTurn(job, 'Read it.')
  })

  it('lets the PM comment on any task in its project, as the PM, and rejects other projects\' tasks', async () => {
    const project = await t.createProject()
    const other = await t.createProject()
    const task = await t.createTask(project.slug, { title: 'Add login' })
    const elsewhere = await t.createTask(other.slug, { title: 'Not ours' })

    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Note on ${task.ref}` })
    const job = await runner.nextTurn(m => m.repository === project.repository)

    const before = t.events.length
    expect(await runner.call(job.runId, job.leaseEpoch, 'add_comment', { taskRef: task.ref, body: 'A follow-up task changes this' })).toMatchObject({ ok: true })
    const added = await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}/comments`).then(r => r.json()) as Comment[]
    expect(added).toMatchObject([{ body: 'A follow-up task changes this', pinned: false, author: { kind: 'agent', role: 'pm', runId: job.runId } }])
    expect(t.events.slice(before)).toContainEqual({ type: 'comment.created', comment: added[0] })

    const rejected = await runner.call(job.runId, job.leaseEpoch, 'add_comment', { taskRef: elsewhere.ref, body: 'Crossing over' })
    expect(rejected).toMatchObject({ ok: false, error: expect.stringContaining(`No task ${elsewhere.ref} in this project`) })
    expect(await t.request('GET', `/api/projects/${other.slug}/tasks/${elsewhere.number}/comments`).then(r => r.json())).toEqual([])
    await endTurn(job, 'Noted.')
  })

  it('gives the PM an attachment from its own project as an image, and refuses other projects\' and unknown ids', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const project = await t.createProject()
    const other = await t.createProject()
    const upload = (slug: string) => t.request('POST', `/api/projects/${slug}/attachments?name=login.png`, new Blob([png], { type: 'image/png' })).then(r => r.json()) as Promise<Attachment>
    const own = await upload(project.slug)
    const foreign = await upload(other.slug)

    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Plan from ![login](attachment:${own.id})` })
    const job = await runner.nextTurn(m => m.repository === project.repository)
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_attachment', { attachmentId: own.id })).toMatchObject({
      ok: true,
      result: { id: own.id, fileName: 'login.png', mimeType: 'image/png', byteSize: png.byteLength, images: [{ mimeType: 'image/png', dataBase64: png.toString('base64') }] }
    })
    for (const id of [foreign.id, '00000000-0000-4000-8000-000000000000', 'nope']) {
      expect(await runner.call(job.runId, job.leaseEpoch, 'get_attachment', { attachmentId: id })).toMatchObject({ ok: false, error: expect.stringContaining(id) })
    }
    await endTurn(job, 'Looked at it.')
  })

  it('lets the PM upload an image into its project to show in what it writes (D39)', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const project = await t.createProject()
    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Show me the funnel' })
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const uploaded = await runner.call(job.runId, job.leaseEpoch, 'upload_media', { path: '/work/funnel.png', file: { fileName: 'funnel.png', contentType: 'image/png', dataBase64: png.toString('base64') } }) as { ok: true, result: Attachment & { markdown: string } }
    expect(uploaded).toMatchObject({ ok: true, result: { mimeType: 'image/png', fileName: 'funnel.png', markdown: `![funnel](attachment:${uploaded.result.id})` } })
    const served = await t.request('GET', `/api/attachments/${uploaded.result.id}/file`)
    expect(Buffer.from(await served.arrayBuffer())).toEqual(png)
    await endTurn(job, `Here it is: ${uploaded.result.markdown}`)
  })

  it('lists a task\'s images in the PM\'s get_task', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const image = await t.request('POST', `/api/projects/${project.slug}/attachments?name=login.png`, new Blob([png], { type: 'image/png' })).then(r => r.json()) as Attachment
    const task = await t.createTask(project.slug, { description: { type: 'doc', content: [{ type: 'image', attrs: { src: `attachment:${image.id}` } }] } })

    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Refine ${task.ref}` })
    const job = await runner.nextTurn(m => m.repository === project.repository)
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_task', { taskRef: task.ref })).toMatchObject({
      ok: true,
      result: { attachments: [{ id: image.id, fileName: 'login.png', foundIn: ['the description'] }] }
    })
    await endTurn(job, 'Read it.')
  })

  // A Backlog task with a dependency and two criteria, to refine by ref
  async function backlogSetup() {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const base = await t.createTask(project.slug, { title: 'User table' })
    const other = await t.createTask(project.slug, { title: 'Sessions' })
    const target = await t.createTask(project.slug, {
      title: 'Add login',
      dependsOn: [base.number],
      acceptanceCriteria: ['Shows an error on a bad password', 'Remembers the session']
    })
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Refine ${target.ref}` }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    const getTask = (ref: string) => t.request('GET', `/api/tasks/${ref}`).then(r => r.json()) as Promise<Task>
    const count = async () => (await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))).length
    // Revises the target by ref (written in lower case) and adds one new task
    const revise = () => runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([
      {
        ref: target.ref.toLowerCase(),
        title: 'Add email login',
        description: '## Why\n\nPasswords only',
        acceptanceCriteria: ['Shows an error on a bad password', 'Locks the account after 5 tries'],
        priority: 'urgent',
        humanReview: true,
        dependsOn: [other.ref, 't2']
      },
      { title: 'Rate limiter' }
    ]))
    return { project, base, other, target, created, job, getTask, count, revise }
  }

  it('revises a Backlog task by ref without creating a new one, staging the edits until Add to backlog', async () => {
    const { project, base, other, target, created, job, getTask, count, revise } = await backlogSetup()
    expect(await count()).toBe(3)

    const proposed = await revise()
    expect(proposed).toMatchObject({ ok: true, result: { version: 1, tasks: [{ key: 't1', ref: target.ref, change: 'added', revises: true }, { key: 't2', change: 'added', revises: false }] } })
    // Only the new task is created; the referenced one is untouched
    expect(await count()).toBe(4)
    const before = await getTask(target.ref)
    expect(before).toMatchObject({ title: 'Add login', status: 'backlog', priority: 'medium', humanReview: false, dependsOn: [base.ref], parentId: null })
    expect(before.acceptanceCriteria.map(c => [c.id, c.text])).toEqual(target.acceptanceCriteria.map(c => [c.id, c.text]))
    expect(richTextToMarkdown(before.description)).toBe('Email and password')

    // The plan shows the staged edits under the task's own ref
    const [v1] = (await session(created.id)).plans
    const rateLimiter = v1!.tasks[1]!.ref!
    expect(v1!.tasks).toMatchObject([
      { key: 't1', ref: target.ref, revises: true, title: 'Add email login', status: 'backlog', priority: 'urgent', humanReview: true, dependsOn: [other.ref, rateLimiter], parentId: null },
      { key: 't2', revises: false, title: 'Rate limiter', status: 'draft' }
    ])
    await endTurn(job, 'Proposed.')

    const approved = await t.request('POST', `/api/reins/plans/${v1!.id}/approve`, { to: 'backlog' })
    expect(approved.status).toBe(200)
    const after = await getTask(target.ref)
    expect(after).toMatchObject({ title: 'Add email login', status: 'backlog', priority: 'urgent', humanReview: true, dependsOn: [other.ref, rateLimiter], parentId: null })
    expect(v1!.parentId).toBeNull()
    expect(richTextToMarkdown(after.description)).toBe('## Why\n\nPasswords only')
    // The unchanged criterion keeps its ID; the new one gets its own
    expect(after.acceptanceCriteria.map(c => c.text)).toEqual(['Shows an error on a bad password', 'Locks the account after 5 tries'])
    expect(after.acceptanceCriteria[0]!.id).toBe(target.acceptanceCriteria[0]!.id)
    expect(after.acceptanceCriteria[1]!.id).not.toBe(target.acceptanceCriteria[1]!.id)
    expect((await getTask(rateLimiter)).status).toBe('backlog')
    expect(await count()).toBe(4)

    const audit = await t.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.taskId, target.id), eq(schema.auditLog.action, 'task.revised')))
    expect(audit).toEqual([expect.objectContaining({ actor: t.actor, detail: expect.objectContaining({ planId: v1!.id, version: 1 }) })])
    void project
  })

  it('moves a revised Backlog task to Ready with its edits on Add to board', async () => {
    const { other, target, created, job, getTask, revise } = await backlogSetup()
    expect(await revise()).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const [v1] = (await session(created.id)).plans
    const approved = await t.request('POST', `/api/reins/plans/${v1!.id}/approve`, { to: 'ready' })
    expect(approved.status).toBe(200)
    expect(await approved.json() as Plan).toMatchObject({ tasks: [{ ref: target.ref, revises: true, status: 'ready' }, { revises: false, status: 'ready' }] })
    const after = await getTask(target.ref)
    expect(after).toMatchObject({ title: 'Add email login', status: 'ready', dependsOn: [other.ref, v1!.tasks[1]!.ref] })
    expect(after.acceptanceCriteria.map(c => c.text)).toEqual(['Shows an error on a bad password', 'Locks the account after 5 tries'])
    expect(after.acceptanceCriteria[0]!.id).toBe(target.acceptanceCriteria[0]!.id)
    expect(await t.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.taskId, target.id), eq(schema.auditLog.action, 'task.revised')))).toHaveLength(1)
  })

  it('only un-stages a revised task a later version drops, never deleting or changing it', async () => {
    const { target, created, job, getTask, count, revise } = await backlogSetup()
    expect(await revise()).toMatchObject({ ok: true })
    const v2 = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ key: 't2', title: 'Rate limiter' }]))
    expect(v2).toMatchObject({ ok: true, result: { version: 2, tasks: [{ key: 't2', change: 'unchanged' }, { key: 't1', ref: target.ref, change: 'removed' }] } })
    await endTurn(job, 'Dropped it.')
    expect(await count()).toBe(4)
    const latest = (await session(created.id)).plans[1]!
    expect((await t.request('POST', `/api/reins/plans/${latest.id}/approve`, { to: 'ready' })).status).toBe(200)
    const after = await getTask(target.ref)
    expect(after).toMatchObject({ title: 'Add login', status: 'backlog', acceptanceCriteria: target.acceptanceCriteria.map(c => ({ id: c.id, text: c.text })) })
    expect(await t.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.taskId, target.id), eq(schema.auditLog.action, 'task.revised')))).toEqual([])
  })

  it('rejects ref-shaped keys and resolves mixed-case dependencies to revised tasks', async () => {
    const { target, job, created } = await backlogSetup()
    const propose = (input: Parameters<typeof plan>[0]) => runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan(input))
    expect(await propose([{ key: target.ref }, { dependsOn: [target.ref] }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('key_shaped_like_ref') })
    expect(await propose([{ key: target.ref.toLowerCase() }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('looks like a task ref') })
    expect(await propose([{ ref: target.ref.toLowerCase(), dependsOn: ['t2'] }, { dependsOn: [target.ref.toLowerCase()] }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('cycle') })
    const result = await propose([{ ref: target.ref.toLowerCase() }, { dependsOn: [target.ref.toLowerCase()] }])
    expect(result).toMatchObject({ ok: true, result: { tasks: [
      { key: 't1', ref: target.ref, revises: true },
      { key: 't2' }
    ] } })
    expect((await session(created.id)).plans.at(-1)!.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 't2', dependsOn: [target.ref] })
    ]))
    await endTurn(job, 'Dependencies checked.')
  })

  it('rejects a ref that is unknown, deleted, from another project or past the Backlog, saying why', async () => {
    const { project, target, job, count } = await backlogSetup()
    const deleted = await t.createTask(project.slug, { title: 'Old idea' })
    expect((await t.request('DELETE', `/api/projects/${project.slug}/tasks/${deleted.number}`)).status).toBe(204)
    const started = await t.createTask(project.slug, { title: 'Started' })
    await t.db.update(tasks).set({ status: 'in_progress' }).where(eq(tasks.id, started.id))
    const elsewhere = await t.createProject()
    const foreign = await t.createTask(elsewhere.slug, { title: 'Foreign' })
    const tasksBefore = await count()

    const propose = (ref: string) => runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ ref, title: 'Revised' }]))
    expect(await propose(`${project.prefix}-999`)).toMatchObject({ ok: false, error: expect.stringContaining(`${project.prefix}-999`) })
    expect(await propose(deleted.ref)).toMatchObject({ ok: false, error: expect.stringMatching(new RegExp(`${deleted.ref}.*deleted`)) })
    expect(await propose(foreign.ref)).toMatchObject({ ok: false, error: expect.stringMatching(new RegExp(`${foreign.ref}.*project`)) })
    expect(await propose(started.ref)).toMatchObject({ ok: false, error: expect.stringMatching(new RegExp(`${started.ref}.*in_progress`)) })
    // A dependency may name any existing task, but not a deleted one
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ dependsOn: [deleted.ref] }]))).toMatchObject({ ok: false, error: expect.stringContaining('deleted_ref') })
    expect(await count()).toBe(tasksBefore)
    expect((await t.request('GET', `/api/tasks/${target.ref}`).then(r => r.json()) as Task).title).toBe('Add login')
    await endTurn(job, 'Nothing saved.')
  })

  const lease = (runId: string) => ({ leaseRunId: runId, leaseRole: 'developer' as const, leaseAcquiredAt: new Date(), leaseHeartbeatAt: new Date(), leaseExpiresAt: new Date(Date.now() + 60_000) })
  const noLease = { leaseRunId: null, leaseRole: null, leaseAcquiredAt: null, leaseHeartbeatAt: null, leaseExpiresAt: null }

  it('revises an unclaimed Ready task, which stays in Ready whichever way the plan is approved', async () => {
    for (const to of ['ready', 'backlog'] as const) {
      const { target, created, job, getTask, revise } = await backlogSetup()
      await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, target.id))
      expect(await revise()).toMatchObject({ ok: true, result: { tasks: [{ ref: target.ref, revises: true }, { revises: false }] } })
      expect((await getTask(target.ref)).title).toBe('Add login')
      await endTurn(job, 'Revised.')
      const [plan] = (await session(created.id)).plans
      const approved = await t.request('POST', `/api/reins/plans/${plan!.id}/approve`, { to })
      expect(approved.status).toBe(200)
      expect(await getTask(target.ref)).toMatchObject({ title: 'Add email login', status: 'ready', priority: 'urgent' })
    }
  })

  it('rejects revising a Ready task with a lease or earlier runs, pointing at update_task', async () => {
    const { project, target, job, getTask } = await backlogSetup()
    const propose = (ref: string) => runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ ref, title: 'Revised' }]))
    // The run that picked it up has ended, and the task went back to Ready
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, target.id))
    const [developer] = await t.db.select().from(agents).where(eq(agents.role, 'developer')).limit(1)
    await t.db.insert(runs).values({ agentId: developer!.id, projectId: project.id, taskId: target.id, role: 'developer', state: 'failed', endedAt: new Date(), leaseEpoch: 1, queuedAt: new Date() })
    const ran = await propose(target.ref)
    expect(ran).toMatchObject({ ok: false, error: expect.stringContaining(target.ref) })
    expect(ran).toMatchObject({ error: expect.stringContaining('update_task') })

    for (const fields of [{ branch: 'existing' }, { prNumber: 5, prUrl: 'https://example.org/5' }]) {
      const returning = await t.createTask(project.slug)
      await t.db.update(tasks).set({ status: 'ready', ...fields }).where(eq(tasks.id, returning.id))
      expect(await propose(returning.ref)).toMatchObject({ ok: false })
    }

    const leased = await t.createTask(project.slug, { title: 'Leased' })
    // A developer run holds it (PM turns are Reins' and hold no lease)
    const [holder] = await t.db.insert(runs).values({ agentId: developer!.id, projectId: project.id, taskId: leased.id, role: 'developer', state: 'running', leaseEpoch: 1, queuedAt: new Date() }).returning()
    await t.db.update(tasks).set({ status: 'ready', ...lease(holder!.id) }).where(eq(tasks.id, leased.id))
    expect(await propose(leased.ref)).toMatchObject({ ok: false, error: expect.stringContaining(leased.ref) })
    await t.db.update(tasks).set(noLease).where(eq(tasks.id, leased.id))
    await t.db.update(runs).set({ state: 'failed', endedAt: new Date() }).where(eq(runs.id, holder!.id))
    expect((await getTask(target.ref)).title).toBe('Add login')
    await endTurn(job, 'Nothing saved.')
  })

  it('refuses approval with a problem naming a revised task claimed since, applying none of the plan', async () => {
    const claimed: ((task: Task, runId: string) => Promise<unknown>)[] = [
      (task, runId) => t.db.update(tasks).set({ status: 'in_progress', ...lease(runId) }).where(eq(tasks.id, task.id)),
      // Still Ready, but a run has it: the status alone doesn't show this
      (task, runId) => t.db.update(tasks).set({ status: 'ready', ...lease(runId) }).where(eq(tasks.id, task.id))
    ]
    for (const claim of claimed) {
      const { project, target, created, job, getTask, count, revise } = await backlogSetup()
      await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, target.id))
      expect(await revise()).toMatchObject({ ok: true })
      await endTurn(job, 'Revised.')
      const [proposed] = (await session(created.id)).plans
      const rateLimiter = proposed!.tasks[1]!.ref!
      const before = await count()
      // A developer run claims it (PM turns are Reins' and hold no lease)
      const [developer] = await t.db.select().from(agents).where(eq(agents.role, 'developer')).limit(1)
      const [holder] = await t.db.insert(runs).values({ agentId: developer!.id, projectId: project.id, taskId: target.id, role: 'developer', state: 'running', leaseEpoch: 1, queuedAt: new Date() }).returning()
      await claim(target, holder!.id)

      const refused = await t.request('POST', `/api/reins/plans/${proposed!.id}/approve`, { to: 'ready' })
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ error: { code: 'plan_not_approvable', problems: [{ code: 'ref_not_revisable', key: 't1', ref: target.ref, message: expect.stringContaining(target.ref) }] } })
      expect(await getTask(target.ref)).toMatchObject({ title: 'Add login', priority: 'medium' })
      expect(await getTask(rateLimiter)).toMatchObject({ status: 'draft' })
      expect(await count()).toBe(before)
      expect((await session(created.id)).plans[0]).toMatchObject({ status: 'proposed' })
      await t.db.update(tasks).set(noLease).where(eq(tasks.projectId, project.id))
      await t.db.update(runs).set({ state: 'failed', endedAt: new Date() }).where(eq(runs.id, holder!.id))
    }
  })

  it('tells the PM which revised task stopped approve_plan', async () => {
    const { target, created, job, revise } = await backlogSetup()
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, target.id))
    expect(await revise()).toMatchObject({ ok: true })
    await endTurn(job, 'Revised.')
    await t.db.update(tasks).set({ status: 'in_progress' }).where(eq(tasks.id, target.id))
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Looks good, add it to the board' })).status).toBeLessThan(300)
    const next = await runner.nextTurn(m => m.planSessionId === created.id)
    expect(await runner.call(next.runId, next.leaseEpoch, 'approve_plan', { to: 'ready' })).toMatchObject({ ok: false, error: expect.stringContaining(`${target.ref} is in_progress`) })
    await endTurn(next, 'Not approved.')
  })

  it('tells the PM a revised Ready task stayed on the board', async () => {
    const { target, created, job, revise } = await backlogSetup()
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, target.id))
    expect(await revise()).toMatchObject({ ok: true })
    await endTurn(job, 'Revised.')
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Looks good, add it to the backlog' })).status).toBeLessThan(300)
    const next = await runner.nextTurn(m => m.planSessionId === created.id)
    expect(await runner.call(next.runId, next.leaseEpoch, 'approve_plan', { to: 'backlog' })).toMatchObject({ ok: true, result: { message: expect.stringContaining('1 task in the Backlog, 1 on the board') } })
    await endTurn(next, 'Approved.')
  })

  it('revises a task an approved version of the same session put on the board', async () => {
    const { project, job, created, getTask } = await backlogSetup()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'First cut' }]))).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const [first] = (await session(created.id)).plans
    expect((await t.request('POST', `/api/reins/plans/${first!.id}/approve`, { to: 'ready' })).status).toBe(200)
    const ref = first!.tasks[0]!.ref!
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Rename it' })).status).toBeLessThan(300)
    const next = await runner.nextTurn(m => m.planSessionId === created.id)
    expect(await runner.call(next.runId, next.leaseEpoch, 'propose_plan', plan([{ ref, title: 'Second cut' }]))).toMatchObject({ ok: true, result: { tasks: [{ ref, revises: true }] } })
    await endTurn(next, 'Revised.')
    const latest = (await session(created.id)).plans.at(-1)!
    expect((await t.request('POST', `/api/reins/plans/${latest.id}/approve`, { to: 'ready' })).status).toBe(200)
    expect(await getTask(ref)).toMatchObject({ title: 'Second cut', status: 'ready' })
  })

  it('spans several tasks with subtasks, keeping each one a revision still names and deleting the one it drops', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan accounts' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const parents = [{ key: 'e1', title: 'Login' }, { key: 'e2', title: 'Billing' }, { key: 'e3', title: 'Audit' }]
    const subtask = (key: string, parent: string, title: string, dependsOn: string[] = []) => ({ key, parent, title, description: 'Build it', type: 'task', acceptanceCriteria: ['It works'], dependsOn })

    // A subtask can only name a parent the plan gives
    const unknown = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', { ...plan([]), parents: parents.slice(0, 1), tasks: [subtask('t1', 'e1', 'Login form'), subtask('t2', 'e1', 'Logout'), subtask('t3', 'e9', 'Lost')] })
    expect(unknown).toMatchObject({ ok: false, error: expect.stringContaining('unknown_delivery') })
    expect(await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))).toEqual([])

    const v1 = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', {
      ...plan([]),
      parents,
      tasks: [subtask('t1', 'e1', 'Login form'), subtask('t2', 'e1', 'Logout'), subtask('t3', 'e2', 'Invoices', ['t1']), subtask('t4', 'e2', 'Receipts'), subtask('t5', 'e3', 'Audit log'), subtask('t6', 'e3', 'Audit export')]
    })
    expect(v1).toMatchObject({ ok: true })
    const first = (await session(created.id)).plans[0]!
    expect(first.deliveries.map(e => [e.key, e.title])).toEqual([['e1', 'Login'], ['e2', 'Billing'], ['e3', 'Audit']])
    expect(first.parentId).toBe(first.deliveries[0]!.id)
    const [login, billing, audit] = first.deliveries.map(e => e.id)
    expect(first.tasks.map(x => x.parentId)).toEqual([login, login, billing, billing, audit, audit])

    // v2 renames Billing, moves the login form into it and drops Audit
    const v2 = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', {
      ...plan([]),
      parents: [{ key: 'e1', title: 'Login' }, { key: 'e2', title: 'Payments' }],
      tasks: [subtask('t1', 'e2', 'Login form'), subtask('t3', 'e2', 'Invoices', ['t1']), subtask('t4', 'e2', 'Receipts'), subtask('t2', 'e1', 'Logout'), subtask('t7', 'e1', 'Reset password')]
    })
    expect(v2).toMatchObject({ ok: true, result: { tasks: expect.arrayContaining([{ key: 't1', change: 'changed' }, { key: 't3', change: 'unchanged' }, { key: 't7', change: 'added' }, { key: 't5', change: 'removed' }, { key: 't6', change: 'removed' }].map(change => expect.objectContaining(change))) } })
    const second = (await session(created.id)).plans[1]!
    expect(second.deliveries.map(e => [e.key, e.id, e.title])).toEqual([['e1', login, 'Login'], ['e2', billing, 'Payments']])
    expect(second.tasks.filter(x => x.ref).map(x => x.parentId)).toEqual([billing, billing, billing, login, login])
    expect(await t.db.select().from(deliveries).where(eq(deliveries.id, audit!))).toEqual([])
    await endTurn(job, 'Proposed.')
  })

  it('gives a task that leaves out parent no task, even when the plan has parents', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan login' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const proposed = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', {
      ...plan([]),
      parents: [{ key: 'e1', title: 'Login' }],
      tasks: [
        { key: 't1', parent: 'e1', title: 'Login form', description: 'Build it', type: 'task', acceptanceCriteria: ['It works'] },
        { key: 't3', parent: 'e1', title: 'Logout', description: 'Build it', type: 'task', acceptanceCriteria: ['It works'] },
        { key: 't2', title: 'Fix typo', description: 'Fix it', type: 'bug', acceptanceCriteria: ['It is spelt right'] }
      ]
    })
    expect(proposed).toMatchObject({ ok: true })
    const [v1] = (await session(created.id)).plans
    expect(v1!.deliveries.map(e => e.title)).toEqual(['Login'])
    expect(v1!.parentId).toBe(v1!.deliveries[0]!.id)
    expect(v1!.tasks.map(x => [x.title, x.parentId])).toEqual([['Login form', v1!.deliveries[0]!.id], ['Logout', v1!.deliveries[0]!.id], ['Fix typo', null]])
    const rows = await t.db.select().from(tasks).where(and(eq(tasks.projectId, project.id), ne(tasks.status, 'parent'))).orderBy(tasks.number)
    expect(rows.map(r => [r.title, r.parentId])).toEqual([['Login form', v1!.deliveries[0]!.id], ['Logout', v1!.deliveries[0]!.id], ['Fix typo', null]])
    expect(await t.db.select().from(deliveries).where(and(eq(deliveries.projectId, project.id), isNotNull(deliveries.reviewMode)))).toHaveLength(1)
    await endTurn(job, 'Proposed.')
  })

  it('refuses locked delivery mode changes in reopened approved plans without saving the revision (D27)', async () => {
    async function request(method: string, path: string, body?: unknown) {
      const response = await t.request(method, path, body)
      expect(response.ok).toBe(true)
      return response.json() as Promise<unknown>
    }
    const project = await t.createProject()
    await request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    const created = await request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan login in a delivery' }) as PlanSessionDetail
    let job = await runner.nextTurn(m => m.planSessionId === created.id)
    async function propose(reviewMode?: string, title = 'Login') {
      const input = {
        ...plan([]),
        parents: [{ key: 'login', title, ...(reviewMode && { reviewMode }) }],
        tasks: plan([{}, {}]).tasks.map(x => ({ ...x, parent: 'login' }))
      }
      return runner.call(job.runId, job.leaseEpoch, 'propose_plan', input)
    }
    // each_task is retired: a plan can't choose it
    expect(await propose('each_task')).toMatchObject({ ok: false, error: expect.stringContaining('reviewMode') })
    expect(await propose('direct')).toMatchObject({ ok: true })
    // A Draft revision with no PR work can still change the mode.
    expect(await propose('parent')).toMatchObject({ ok: true })
    const draft = await request('GET', `/api/reins/sessions/${created.id}`) as PlanSessionDetail
    const latest = draft.plans.at(-1)!
    const parentId = latest.deliveries[0]!.id
    expect(latest).toMatchObject({ status: 'proposed', deliveries: [{ reviewMode: 'parent' }], tasks: [{ status: 'draft' }, { status: 'draft' }] })
    await endTurn(job, 'Ready for approval.')
    const approved = await request('POST', `/api/reins/plans/${latest.id}/approve`) as Plan
    expect(approved).toMatchObject({ status: 'approved', tasks: [{ status: 'ready' }, { status: 'ready' }] })
    await t.db.update(tasks).set({ status: 'merged' }).where(inArray(tasks.id, approved.tasks.map(x => x.taskId!)))
    await request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Revisit the plan' })
    job = await runner.nextTurn(m => m.planSessionId === created.id)
    const before = await request('GET', `/api/reins/sessions/${created.id}`) as PlanSessionDetail
    for (const mode of ['direct']) {
      expect(await propose(mode, 'Must roll back')).toMatchObject({ ok: false, error: expect.stringContaining('review mode') })
      expect((await request('GET', `/api/reins/sessions/${created.id}`) as PlanSessionDetail).plans).toEqual(before.plans)
      expect(await request('GET', `/api/deliveries/${parentId}`)).toMatchObject({ reviewMode: 'parent', title: 'Login', tasks: [{ status: 'merged' }, { status: 'merged' }] })
    }
    // The mode itself, not the fact of revising a live delivery, is locked.
    expect(await propose('parent', 'Allowed metadata')).toMatchObject({ ok: true })
    expect(await propose(undefined, 'Mode omitted')).toMatchObject({ ok: true })
    expect(await request('GET', `/api/deliveries/${parentId}`)).toMatchObject({ reviewMode: 'parent', title: 'Mode omitted', tasks: [{ status: 'merged' }, { status: 'merged' }] })
    const after = await request('GET', `/api/reins/sessions/${created.id}`) as PlanSessionDetail
    expect(after.plans).toHaveLength(before.plans.length + 2)
    expect(after.plans.at(-1)).toMatchObject({ status: 'proposed', deliveries: [{ reviewMode: 'parent' }] })
    await endTurn(job, 'Kept the delivery review mode.')
  })

  it('stores each delivery\'s review mode from the plan or the project\'s default, and rejects an unknown one (D27)', async () => {
    const project = await t.createProject()
    expect(project.defaultReviewMode).toBe('parent')
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan login' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const propose = (parentsIn: object[]) => runner.call(job.runId, job.leaseEpoch, 'propose_plan', {
      ...plan([]),
      parents: parentsIn,
      tasks: parentsIn.flatMap((_, i) => ['a', 'b'].map(part => ({ key: `t${i + 1}${part}`, parent: `e${i + 1}`, title: `Task ${i + 1}${part}`, description: 'Build it', type: 'task', acceptanceCriteria: ['It works'] })))
    })

    for (const reviewMode of ['later', 'each_task']) {
      const bad = await propose([{ key: 'e1', title: 'Login', reviewMode }])
      expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('reviewMode') })
    }
    expect(await t.db.select().from(deliveries).where(and(eq(deliveries.projectId, project.id), isNotNull(deliveries.reviewMode)))).toEqual([])

    expect(await propose([{ key: 'e1', title: 'Login' }, { key: 'e2', title: 'Logout', reviewMode: 'direct' }])).toMatchObject({ ok: true })
    const [v1] = (await session(created.id)).plans
    expect(v1!.deliveries.map(e => [e.title, e.reviewMode])).toEqual([['Login', 'parent'], ['Logout', 'direct']])

    // The next new delivery takes the changed default; a revision that leaves
    // the mode out keeps each existing delivery's
    expect((await t.request('PATCH', `/api/projects/${project.slug}`, { defaultReviewMode: 'direct' })).status).toBe(200)
    expect(await propose([{ key: 'e1', title: 'Login' }, { key: 'e2', title: 'Logout' }, { key: 'e3', title: 'Reset' }])).toMatchObject({ ok: true })
    const v2 = (await session(created.id)).plans[1]!
    expect(v2.deliveries.map(e => [e.title, e.reviewMode])).toEqual([['Login', 'parent'], ['Logout', 'direct'], ['Reset', 'direct']])

    const approved = await t.request('POST', `/api/reins/plans/${v2.id}/approve`, { to: 'backlog' })
    expect(approved.status).toBe(200)
    const delivery = await t.request('GET', `/api/deliveries/${v2.deliveries[1]!.id}`).then(r => r.json()) as DeliveryDetail
    expect(delivery).toMatchObject({ reviewMode: 'direct', branch: null, prNumber: null, prHeadSha: null, reviewState: null })
    await endTurn(job, 'Proposed.')
  })

  it('accepts task, bug, spike and design in propose_plan and rejects the old area types (D19, D20)', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan login' })
    const job = await runner.nextTurn(m => m.repository === project.repository)
    for (const type of ['frontend', 'backend', 'full_stack', 'infrastructure']) {
      expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ type }]))).toMatchObject({ ok: false })
    }
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ type: 'task' }, { type: 'bug' }, { type: 'spike' }, { type: 'design' }]))).toMatchObject({ ok: true })
    const rows = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id)).orderBy(tasks.number)
    expect(rows.map(r => r.type)).toEqual(['task', 'bug', 'spike', 'design'])
    await endTurn(job, 'Proposed.')
  })

  it('gives a design task human review even when the plan sets it false (D20)', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Design login' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const proposed = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ type: 'design', humanReview: false }, { type: 'task', humanReview: false }]))
    expect(proposed).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const [v1] = (await session(created.id)).plans
    expect(await t.request('POST', `/api/reins/plans/${v1!.id}/approve`, { to: 'backlog' }).then(r => r.status)).toBe(200)
    const rows = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id)).orderBy(tasks.number)
    expect(rows.map(r => [r.type, r.humanReview])).toEqual([['design', true], ['task', false]])
  })

  it('gives a Backlog task revised into a design task human review (D20)', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const target = await t.createTask(project.slug, { title: 'Login page', humanReview: false })
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Design ${target.ref}` }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ ref: target.ref, type: 'design', humanReview: false }]))).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const [v1] = (await session(created.id)).plans
    expect(await t.request('POST', `/api/reins/plans/${v1!.id}/approve`, { to: 'backlog' }).then(r => r.status)).toBe(200)
    const after = await t.request('GET', `/api/tasks/${target.ref}`).then(r => r.json()) as Task
    expect(after).toMatchObject({ type: 'design', humanReview: true })
  })

  describe('human review on plan tasks without the flag', () => {
    async function reviewProject(humanReviewDefault: boolean) {
      const project = await t.createProject()
      await t.db.update(schema.projects).set({ paused: true, humanReviewDefault }).where(eq(schema.projects.id, project.id))
      return project
    }

    async function propose(project: { id: string }, input: object) {
      const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan it' }).then(r => r.json()) as PlanSessionDetail
      const job = await runner.nextTurn(m => m.planSessionId === created.id)
      const result = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', input)
      await endTurn(job, 'Proposed.')
      return { result, plans: (await session(created.id)).plans }
    }

    async function approvedReview(project: { id: string }, planId: string) {
      expect(await t.request('POST', `/api/reins/plans/${planId}/approve`, { to: 'backlog' }).then(r => r.status)).toBe(200)
      const rows = await t.db.select().from(tasks).where(and(eq(tasks.projectId, project.id), isNull(tasks.deletedAt))).orderBy(tasks.number)
      return Object.fromEntries(rows.map(r => [r.title, r.humanReview]))
    }

    it('gives a new top-level task the project default and a new sub-task none', async () => {
      const project = await reviewProject(true)
      const { result, plans } = await propose(project, {
        ...plan([{ title: 'Standalone' }, { title: 'Sub-task', parent: 'p1' }, { title: 'Other sub-task', parent: 'p1' }]),
        parents: [{ key: 'p1', title: 'Feature' }]
      })
      expect(result).toMatchObject({ ok: true })
      expect(plans[0]!.tasks.map(task => [task.title, task.humanReview])).toEqual([['Standalone', true], ['Sub-task', false], ['Other sub-task', false]])
      expect(await approvedReview(project, plans[0]!.id)).toMatchObject({ 'Standalone': true, 'Sub-task': false, 'Other sub-task': false })
    })

    it('leaves a new top-level task without review where the project has none by default', async () => {
      const project = await reviewProject(false)
      const { plans } = await propose(project, plan([{ title: 'Standalone' }]))
      expect(plans[0]!.tasks.map(task => task.humanReview)).toEqual([false])
      expect(await approvedReview(project, plans[0]!.id)).toEqual({ Standalone: false })
    })

    it('refuses humanReview false on a new top-level task where the project reviews by default', async () => {
      const project = await reviewProject(true)
      const { result, plans } = await propose(project, plan([{ title: 'Unreviewed', humanReview: false }]))
      expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Unreviewed.*update_task/) })
      expect(plans).toEqual([])
    })

    it('keeps an existing task\'s setting when a revision leaves the flag out', async () => {
      const project = await reviewProject(true)
      const unreviewed = await t.createTask(project.slug, { title: 'Unreviewed', humanReview: false })
      const reviewed = await t.createTask(project.slug, { title: 'Reviewed', humanReview: true })
      const { plans } = await propose(project, plan([{ ref: unreviewed.ref, title: 'Unreviewed' }, { ref: reviewed.ref, title: 'Reviewed' }]))
      expect(plans[0]!.tasks.map(task => [task.title, task.humanReview])).toEqual([['Unreviewed', false], ['Reviewed', true]])
      expect(await approvedReview(project, plans[0]!.id)).toEqual({ Unreviewed: false, Reviewed: true })
    })
  })

  // A design task with v1 superseded, v2 approved and v3 submitted (D20)
  async function designSetup() {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const design = await t.createTask(project.slug, { title: 'Login design', type: 'design' })
    const spec = await t.blobs.put(Buffer.from('# Login\n\n## Screens\n- `login`\n- `login-error`\n'))
    const bundle = await t.blobs.put(Buffer.from('bundle-bytes'))
    const shot = await t.blobs.put(Buffer.from('png-bytes'))
    for (const [version, status] of [[1, 'superseded'], [2, 'approved'], [3, 'submitted']] as const) {
      await t.db.insert(schema.designVersions).values({
        taskId: design.id, version, status, specBlob: spec, bundleBlob: bundle, branch: `design/${design.ref}`, commitSha: `sha${version}`,
        screenshots: [{ blob: shot, fileName: 'login.png', contentType: 'image/png' }]
      })
    }
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: `Plan the build of ${design.ref}` }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    const getTask = (ref: string) => t.request('GET', `/api/tasks/${ref}`).then(r => r.json()) as Promise<Task>
    return { project, design, created, job, getTask, blobs: { spec, bundle, shot } }
  }

  it('gives the PM a design version with get_design: the latest by default, a given version, or a pinned task\'s version (D20)', async () => {
    const { design, created, job } = await designSetup()
    const latest = await runner.call(job.runId, job.leaseEpoch, 'get_design', { taskRef: design.ref.toLowerCase() })
    expect(latest).toMatchObject({
      ok: true,
      result: {
        taskRef: design.ref, title: 'Login design', version: 3, status: 'submitted', branch: `design/${design.ref}`, commitSha: 'sha3', pinnedScreens: null,
        spec: expect.stringContaining('`login-error`'),
        screenshots: [{ fileName: 'login.png', contentType: 'image/png', dataBase64: Buffer.from('png-bytes').toString('base64') }],
        bundle: { dataBase64: Buffer.from('bundle-bytes').toString('base64') }
      }
    })
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_design', { taskRef: design.ref, version: 2 })).toMatchObject({ ok: true, result: { version: 2, status: 'approved', commitSha: 'sha2' } })
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_design', { taskRef: design.ref, version: 9 })).toMatchObject({ ok: false, error: expect.stringContaining('v9') })

    // A build task pinned to v2 reads v2 and its screens
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Login form', design: { taskRef: design.ref, version: 2, screens: ['login'] } }]))).toMatchObject({ ok: true })
    const [v1] = (await session(created.id)).plans
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_design', { taskRef: v1!.tasks[0]!.ref })).toMatchObject({ ok: true, result: { taskRef: design.ref, version: 2, pinnedScreens: ['login'] } })
    expect(await runner.call(job.runId, job.leaseEpoch, 'get_design', { taskRef: 'NOPE-1' })).toMatchObject({ ok: false, error: expect.stringContaining('No task NOPE-1') })
    await endTurn(job, 'Read it.')
  })

  it('keeps a task\'s design pin from proposal through approval and shows it on the task (D20)', async () => {
    const { design, created, job, getTask } = await designSetup()
    const pin = { taskRef: design.ref.toLowerCase(), version: 2, screens: ['login', 'login-error'] }
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Login form', design: pin }, { title: 'API' }]))).toMatchObject({ ok: true })
    const [v1] = (await session(created.id)).plans
    const [form, api] = v1!.tasks
    expect((await getTask(form!.ref!)).design).toEqual({ taskRef: design.ref, version: 2, screens: ['login', 'login-error'], newerVersion: null })
    expect((await getTask(api!.ref!)).design).toBeNull()

    // An unchanged revision keeps the pin and counts the task as unchanged
    const again = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Login form', design: pin }, { title: 'API' }]))
    expect(again).toMatchObject({ ok: true, result: { version: 2, tasks: [{ key: 't1', change: 'unchanged' }, { key: 't2', change: 'unchanged' }] } })
    const [, v2] = (await session(created.id)).plans
    await endTurn(job, 'Proposed.')

    expect(await t.request('POST', `/api/reins/plans/${v2!.id}/approve`, { to: 'ready' }).then(r => r.status)).toBe(200)
    expect(await getTask(form!.ref!)).toMatchObject({ status: 'ready', design: { taskRef: design.ref, version: 2, screens: ['login', 'login-error'] } })
  })

  it('rejects a pin to a design version that isn\'t approved, doesn\'t exist or isn\'t a design, and lists the screens a pin needs (D20)', async () => {
    const { project, design, job } = await designSetup()
    const other = await t.createTask(project.slug, { title: 'Not a design' })
    const count = async () => (await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))).length
    const before = await count()
    const propose = (pin: { taskRef: string, version: number, screens: string[] }) => runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ design: pin }]))
    expect(await propose({ taskRef: design.ref, version: 1, screens: ['login'] })).toMatchObject({ ok: false, error: expect.stringContaining('superseded') })
    expect(await propose({ taskRef: design.ref, version: 3, screens: ['login'] })).toMatchObject({ ok: false, error: expect.stringContaining('design_not_approved') })
    expect(await propose({ taskRef: design.ref, version: 7, screens: ['login'] })).toMatchObject({ ok: false, error: expect.stringContaining('design_not_found') })
    expect(await propose({ taskRef: other.ref, version: 1, screens: ['login'] })).toMatchObject({ ok: false, error: expect.stringContaining('isn\'t a design task') })
    expect(await propose({ taskRef: 'XYZ-1', version: 1, screens: ['login'] })).toMatchObject({ ok: false, error: expect.stringContaining('design_not_found') })
    expect(await propose({ taskRef: design.ref, version: 2, screens: [] })).toMatchObject({ ok: false, error: expect.stringContaining('design_without_screens') })
    // Nothing was saved
    expect(await count()).toBe(before)
    await endTurn(job, 'Could not plan.')
  })

  it('stages a pin on a revised Backlog task and writes it on approval (D20)', async () => {
    const { project, design, job, created, getTask } = await designSetup()
    await endTurn(job, 'Hi.')
    const target = await t.createTask(project.slug, { title: 'Login form' })
    await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: `Pin ${target.ref}` })
    const next = await runner.nextTurn(m => m.planSessionId === created.id && m.runId !== job.runId)
    expect(await runner.call(next.runId, next.leaseEpoch, 'propose_plan', plan([{ ref: target.ref, title: 'Login form', design: { taskRef: design.ref, version: 2, screens: ['login'] } }]))).toMatchObject({ ok: true })
    // Staged, not yet written
    expect((await getTask(target.ref)).design).toBeNull()
    await endTurn(next, 'Proposed.')
    const [v1] = (await session(created.id)).plans
    expect(await t.request('POST', `/api/reins/plans/${v1!.id}/approve`, { to: 'backlog' }).then(r => r.status)).toBe(200)
    expect((await getTask(target.ref)).design).toEqual({ taskRef: design.ref, version: 2, screens: ['login'], newerVersion: null })
  })

  it('creates flag_stale_docs tasks with type task', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'The docs are out of date' })
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const flagged = await runner.call(job.runId, job.leaseEpoch, 'flag_stale_docs', { title: 'Update the docs', description: 'The runner page is stale' })
    expect(flagged).toMatchObject({ ok: true })
    const rows = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))
    expect(rows.map(r => [r.title, r.type])).toEqual([['Update the docs', 'task']])
    await endTurn(job, 'Flagged.')
  })

  it('takes a Backlog task out of its delivery when a revision by ref leaves out delivery', async () => {
    const { project, target, job, getTask, revise } = await backlogSetup()
    const [delivery] = await insertDeliveries(t.db, { projectId: project.id, title: 'Accounts', createdBy: t.actor }).returning()
    await t.db.update(tasks).set({ parentId: delivery!.id }).where(eq(tasks.id, target.id))
    expect(await revise()).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const plans = (await session(job.planSessionId!)).plans
    expect(plans[0]!.tasks[0]).toMatchObject({ ref: target.ref, revises: true, parentId: null })
    // Staged only: the task keeps its delivery until approval
    expect((await getTask(target.ref)).parentId).toBe(delivery!.id)
    expect((await t.request('POST', `/api/reins/plans/${plans[0]!.id}/approve`, { to: 'backlog' })).status).toBe(200)
    expect(await getTask(target.ref)).toMatchObject({ title: 'Add email login', parentId: null })
  })

  // Plans saved before plan_deliveries, or with the implicit delivery named after the
  // plan, have only plans.parentId
  async function oldPlanSetup() {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan login' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Login form' }, { title: 'Logout' }]))).toMatchObject({ ok: true })
    const [v1] = (await session(created.id)).plans
    const [delivery] = await insertDeliveries(t.db, { projectId: project.id, title: 'Login', createdBy: t.actor }).returning()
    await t.db.update(schema.plans).set({ parentId: delivery!.id }).where(eq(schema.plans.id, v1!.id))
    await t.db.update(tasks).set({ parentId: delivery!.id }).where(inArray(tasks.id, v1!.tasks.map(x => x.taskId!)))
    return { project, created, job, delivery: delivery! }
  }

  it('still loads a plan that stored only plans.parentId, and keeps its delivery when a revision names one', async () => {
    const { created, job, delivery } = await oldPlanSetup()
    const [v1] = (await session(created.id)).plans
    expect(v1).toMatchObject({ parentId: delivery.id, deliveries: [{ key: 'main', id: delivery.id, title: 'Login' }] })
    expect(v1!.tasks.map(x => x.parentId)).toEqual([delivery.id, delivery.id])

    // A lone delivery under a new key is the same delivery, so the tasks are unchanged
    const v2 = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', {
      ...plan([]),
      parents: [{ key: 'e1', title: 'Sign in' }],
      tasks: plan([{ title: 'Login form' }, { title: 'Logout' }]).tasks.map(x => ({ ...x, parent: 'e1' }))
    })
    expect(v2).toMatchObject({ ok: true, result: { tasks: [{ key: 't1', change: 'unchanged' }, { key: 't2', change: 'unchanged' }] } })
    const second = (await session(created.id)).plans[1]!
    expect(second.deliveries).toEqual([{ key: 'e1', id: delivery.id, title: 'Sign in', reviewMode: 'parent', dependsOn: [] }])
    expect(second.tasks.map(x => x.parentId)).toEqual([delivery.id, delivery.id])
    await endTurn(job, 'Proposed.')
  })

  it('takes an old plan\'s tasks out of its implicit delivery, and deletes it, when a revision leaves out deliveries', async () => {
    const { project, created, job, delivery } = await oldPlanSetup()
    const v2 = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Login form' }, { title: 'Logout' }]))
    expect(v2).toMatchObject({ ok: true, result: { tasks: [{ key: 't1', change: 'changed' }, { key: 't2', change: 'changed' }] } })
    const second = (await session(created.id)).plans[1]!
    expect(second).toMatchObject({ parentId: null, deliveries: [] })
    expect(second.tasks.map(x => x.parentId)).toEqual([null, null])
    expect((await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))).map(r => r.parentId)).toEqual([null, null])
    expect(await t.db.select().from(deliveries).where(eq(deliveries.id, delivery.id))).toEqual([])
    await endTurn(job, 'Proposed.')
  })

  it('shows a delivery with its tasks, Drafts included, and saves edits to it', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan export' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    const exports = plan([{ title: 'CSV export' }, { key: 't2', title: 'Export button', dependsOn: ['t1'] }])
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', { ...exports, parents: [{ key: 'e1', title: 'Login' }], tasks: exports.tasks.map(x => ({ ...x, parent: 'e1' })) })).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const [proposed] = (await session(created.id)).plans

    const deliveries = await t.request('GET', `/api/projects/${project.slug}/deliveries`).then(r => r.json()) as Delivery[]
    expect(deliveries).toEqual([expect.objectContaining({ id: proposed!.parentId, title: 'Login', taskCount: 0, mergedCount: 0 })])
    const detail = await t.request('GET', `/api/deliveries/${proposed!.parentId}`).then(r => r.json()) as DeliveryDetail
    expect(detail.tasks.map(x => [x.title, x.status, x.dependsOn])).toEqual([['CSV export', 'draft', []], ['Export button', 'draft', [`${project.prefix}-1`]]])

    const patched = await t.request('PATCH', `/api/deliveries/${proposed!.parentId}`, { title: 'Exports', description: '## Why\n\nPeople want their data.' })
    expect(await patched.json()).toMatchObject({ title: 'Exports', description: '## Why\n\nPeople want their data.' })
    expect(t.events.some(e => e.type === 'delivery.updated' && e.delivery.title === 'Exports')).toBe(true)
    expect((await t.request('GET', '/api/deliveries/not-an-id')).status).toBe(404)
  })

  it('lets the PM approve a plan when the human asks in chat, recorded as the human\'s approval', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan dark mode' }).then(r => r.json()) as PlanSessionDetail
    const first = await runner.nextTurn(m => m.repository === project.repository)
    expect(await runner.call(first.runId, first.leaseEpoch, 'propose_plan', plan([{ title: 'Theme toggle' }]))).toMatchObject({ ok: true })
    // Not in the turn that proposed it: the human hasn't seen the plan yet
    expect(await runner.call(first.runId, first.leaseEpoch, 'approve_plan', { to: 'ready' })).toMatchObject({ ok: false, error: expect.stringContaining('hasn\'t replied') })
    await endTurn(first, 'Proposed.')

    await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Looks good, add it to the backlog' })
    const second = await runner.nextTurn(m => m.repository === project.repository && m.runId !== first.runId)
    expect(await runner.call(second.runId, second.leaseEpoch, 'approve_plan', { to: 'backlog' })).toMatchObject({ ok: true })
    const afterApproval = await session(created.id)
    expect(afterApproval.plans[0]).toMatchObject({ status: 'approved', tasks: [{ status: 'backlog' }] })
    // Approving through the PM closes the session too
    expect(afterApproval.closed).toBe(true)
    const [closedRow] = await t.db.select().from(schema.conversations).where(eq(schema.conversations.id, created.id))
    expect(closedRow!.closedAt).toBeInstanceOf(Date)
    const [audit] = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'plan.approved')).orderBy(desc(schema.auditLog.id)).limit(1)
    expect(audit).toMatchObject({ actor: t.actor, detail: { to: 'backlog', viaPmRun: second.runId } })
    // Once approved there's nothing left to approve
    expect(await runner.call(second.runId, second.leaseEpoch, 'approve_plan', { to: 'ready' })).toMatchObject({ ok: false, error: expect.stringContaining('no plan waiting') })
    await endTurn(second, 'Added.')
  })

  it('marks a finished PM turn unread, closes the session on approving to the Backlog, and reopens it on a new message', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan search' }).then(r => r.json()) as PlanSessionDetail
    expect(created).toMatchObject({ unread: false, closed: false })
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Search box' }]))).toMatchObject({ ok: true })
    const before = t.events.length
    await endTurn(job, 'Proposed.')

    // The finished turn is unread, and the session event says so
    expect(t.events.slice(before).findLast(e => e.type === 'plan.session' && e.session.id === created.id)).toMatchObject({ session: { unread: true, activeRunId: null } })
    expect((await t.request('GET', '/api/reins/sessions').then(r => r.json()) as PlanSession[]).find(s => s.id === created.id)).toMatchObject({ unread: true, closed: false })
    // Opening it clears it
    expect(await t.request('POST', `/api/reins/sessions/${created.id}/read`).then(r => r.json())).toMatchObject({ unread: false })
    expect((await session(created.id)).unread).toBe(false)

    // Add to Backlog closes the session
    const planId = (await session(created.id)).plans[0]!.id
    const approving = t.events.length
    expect((await t.request('POST', `/api/reins/plans/${planId}/approve`, { to: 'backlog' })).status).toBe(200)
    expect(await session(created.id)).toMatchObject({ closed: true, plans: [{ status: 'approved', tasks: [{ status: 'backlog' }] }] })
    expect(t.events.slice(approving).findLast(e => e.type === 'plan.session' && e.session.id === created.id)).toMatchObject({ session: { closed: true } })
    // Reins closes it once Factory's approval has committed (D36)
    const [row] = await t.db.select().from(schema.conversations).where(eq(schema.conversations.id, created.id))
    const [approvedRow] = await t.db.select().from(schema.plans).where(eq(schema.plans.id, planId))
    expect(row!.closedAt).not.toBeNull()
    expect(approvedRow!.approvedAt).not.toBeNull()

    // A new human message reopens it
    const reopening = t.events.length
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'One more thing' })).status).toBe(201)
    expect(await session(created.id)).toMatchObject({ closed: false, unread: false })
    expect(t.events.slice(reopening).findLast(e => e.type === 'plan.session' && e.session.id === created.id)).toMatchObject({ session: { closed: false } })
    const next = await runner.nextTurn(m => m.planSessionId === created.id && m.runId !== job.runId)
    await endTurn(next, 'Noted.')
    expect(await session(created.id)).toMatchObject({ closed: false, unread: true })
  })

  it('adds a plan\'s Drafts to the Backlog instead of the board', async () => {
    const project = await t.createProject()
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
    const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan search' })
    const created = await res.json() as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Search box' }]))).toMatchObject({ ok: true })
    await endTurn(job, 'Proposed.')
    const [proposed] = (await session(created.id)).plans
    const approved = await t.request('POST', `/api/reins/plans/${proposed!.id}/approve`, { to: 'backlog' })
    expect(approved.status).toBe(200)
    expect(await approved.json() as Plan).toMatchObject({ status: 'approved', tasks: [{ status: 'backlog' }] })
    const backlog = await t.request('GET', `/api/projects/${project.slug}/tasks?view=backlog`).then(r => r.json()) as Task[]
    expect(backlog.map(x => x.title)).toEqual(['Search box'])
  })

  it('refuses a second turn while one is running, and reports a turn that crashed', async () => {
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Hello' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Again' })).status).toBe(409)
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    await expect.poll(async () => {
      const detail = await session(created.id)
      return { last: detail.messages.at(-1), activeRunId: detail.activeRunId }
    }).toMatchObject({ last: { role: 'pm', kind: 'error', text: expect.stringContaining('code 1') }, activeRunId: null })
  })

  it('names a renamed PM in the errors of turns that fail', async () => {
    const agent = () => t.request('GET', '/api/reins/agent').then(r => r.json()) as Promise<{ name: string }>
    const { name } = await agent()
    expect((await t.request('PATCH', '/api/reins/agent', { name: 'Renamed PM' })).status).toBe(200)
    try {
      const project = await t.createProject()
      const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Hello' }).then(r => r.json()) as PlanSessionDetail
      const first = await runner.nextTurn(m => m.repository === project.repository)
      const resetsAt = '2030-01-01T00:00:00.000Z'
      runner.send({ type: 'run.ended', runId: first.runId, leaseEpoch: first.leaseEpoch, exit: { kind: 'rate_limited', resetsAt }, headSha: null })
      await vi.waitFor(async () => {
        const detail = await session(created.id)
        expect(detail.messages.at(-1)).toMatchObject({ role: 'pm', kind: 'error', text: expect.stringMatching(new RegExp(`Renamed PM.*${resetsAt}`)) })
        expect(detail.activeRunId).toBeNull()
      }, { timeout: 5000 })
      // The usage limit holds Juno back until the human resumes it (D3)
      expect(await t.request('GET', '/api/reins/agent').then(r => r.json())).toMatchObject({ pausedUntil: resetsAt })
      expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Again' })).status).toBe(409)

      expect((await t.request('PATCH', '/api/reins/agent', { paused: false })).status).toBe(200)
      expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Again' })).status).toBe(201)
      const second = await runner.nextTurn(m => m.planSessionId === created.id)
      runner.send({ type: 'run.ended', runId: second.runId, leaseEpoch: second.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
      await vi.waitFor(async () => {
        const detail = await session(created.id)
        expect(detail.messages.at(-1)).toMatchObject({ role: 'pm', kind: 'error', text: expect.stringContaining('Renamed PM') })
        expect(detail.activeRunId).toBeNull()
      }, { timeout: 5000 })
    } finally {
      await t.request('PATCH', '/api/reins/agent', { name, paused: false })
    }
  })

  it('runs one turn at a time per session, not per project', async () => {
    const project = await t.createProject()
    const assigned = (sessionId: string) => runner.nextTurn(m => m.planSessionId === sessionId)
    const a = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan search' }).then(r => r.json()) as PlanSessionDetail
    const aJob = await assigned(a.id)
    const b = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan billing' }).then(r => r.json()) as PlanSessionDetail
    const bJob = await assigned(b.id)
    await endTurn(bJob, 'Billing noted.')
    expect((await session(b.id)).activeRunId).toBeNull()

    // A's turn is still running; B's next message starts B's own turn
    const res = await t.request('POST', `/api/reins/sessions/${b.id}/messages`, { text: 'Add invoices' })
    expect(res.status).toBe(201)
    const bNext = await assigned(b.id)
    expect(bNext).toMatchObject({ role: 'pm', repository: project.repository, planSessionId: b.id })

    // Each session shows only its own turn as active
    const c = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan audit' }).then(r => r.json()) as PlanSessionDetail
    const cJob = await assigned(c.id)
    await endTurn(cJob, 'Audit noted.')
    expect((await session(a.id)).activeRunId).toBe(aJob.runId)
    expect((await session(b.id)).activeRunId).toBe(bNext.runId)
    expect((await session(c.id)).activeRunId).toBeNull()
    const list = await t.request('GET', '/api/reins/sessions').then(r => r.json()) as PlanSession[]
    expect(list.filter(x => [a.id, b.id, c.id].includes(x.id)).map(x => [x.id, x.activeRunId])).toEqual(expect.arrayContaining([
      [a.id, aJob.runId], [b.id, bNext.runId], [c.id, null]
    ]))

    // A session whose own turn is active still refuses a second one
    const again = await t.request('POST', `/api/reins/sessions/${a.id}/messages`, { text: 'Again' })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: { code: 'conflict', constraint: 'pm_turn_in_progress' } })

    await endTurn(aJob, 'Search planned.')
    await endTurn(bNext, 'Invoices added.')
    expect((await session(a.id)).activeRunId).toBeNull()
    expect((await session(b.id)).activeRunId).toBeNull()
  })

  it('starts every session\'s turn at once', async () => {
    // Juno has no concurrency (D13): only one turn per session limits it
    const projectA = await t.createProject()
    const projectB = await t.createProject()
    const sessions: PlanSessionDetail[] = []
    for (const [project, text] of [[projectA, 'Plan search'], [projectA, 'Plan billing'], [projectB, 'Plan audit']] as const) {
      const res = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text })
      expect(res.status).toBe(201)
      sessions.push(await res.json() as PlanSessionDetail)
    }
    const jobs = await Promise.all(sessions.map(s => runner.nextTurn(m => m.planSessionId === s.id)))
    // All three were sent to the runner, none held back, and all run together
    const sent = await t.db.select().from(turns).where(inArray(turns.id, jobs.map(j => j.runId)))
    expect(sent.map(r => r.prompt)).toEqual([null, null, null])
    for (const job of jobs) runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: `claude-${job.runId}` })
    await vi.waitFor(async () => {
      const rows = await t.db.select().from(turns).where(inArray(turns.id, jobs.map(j => j.runId)))
      expect(rows.map(r => [r.state, r.startedAt !== null])).toEqual([['running', true], ['running', true], ['running', true]])
    }, { timeout: 5000 })

    // Still one turn at a time per session
    const again = await t.request('POST', `/api/reins/sessions/${sessions[1]!.id}/messages`, { text: 'Again' })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: { code: 'conflict', constraint: 'pm_turn_in_progress' } })

    for (const job of jobs) await endTurn(job, 'Noted.')
    for (const s of sessions) expect((await session(s.id)).activeRunId).toBeNull()
  })

  it('holds queued turns while the PM is paused, and sends them all when it resumes or on the next start pass', async () => {
    const project = await t.createProject()
    // Turns left `queued` with their prompts, as a restart or a pause leaves them
    const queue = async (count: number) => {
      const ids: string[] = []
      for (let i = 0; i < count; i++) {
        const [s] = await t.db.insert(schema.conversations).values({ projectId: project.id, title: `Queued ${i}`, runtime: 'claude-code', createdBy: t.actor }).returning()
        const [turn] = await t.db.insert(turns).values({ conversationId: s!.id, runtime: 'claude-code', prompt: `Queued ${i}` }).returning()
        ids.push(turn!.id)
      }
      return ids
    }

    // Paused: a start pass leaves them queued
    expect((await t.request('PATCH', '/api/reins/agent', { paused: true })).status).toBe(200)
    const paused = await queue(3)
    await t.reins!.turns.dispatch()
    // A sent turn gives up its stored prompt
    const held = await t.db.select().from(turns).where(inArray(turns.id, paused))
    expect(held.map(r => [r.state, r.prompt === null])).toEqual([['queued', false], ['queued', false], ['queued', false]])

    // Resumed: all three go to the runner at once
    expect((await t.request('PATCH', '/api/reins/agent', { paused: false })).status).toBe(200)
    const resumedJobs = await Promise.all(paused.map(id => runner.nextTurn(m => m.runId === id)))
    expect(resumedJobs.map(j => j.runId).sort()).toEqual([...paused].sort())

    // Queued when the server starts: the next start pass sends them all
    const atStart = await queue(3)
    await t.reins!.tick()
    const startJobs = await Promise.all(atStart.map(id => runner.nextTurn(m => m.runId === id)))
    expect(startJobs).toHaveLength(3)
    for (const job of startJobs) runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: `claude-${job.runId}` })
    await expect.poll(async () => {
      const started = await t.db.select().from(turns).where(inArray(turns.id, atStart))
      return started.map(r => [r.state, r.prompt, r.startedAt !== null])
    }).toEqual([['running', null, true], ['running', null, true], ['running', null, true]])

    for (const job of [...resumedJobs, ...startJobs]) await endTurn(job, 'Noted.')
  })

  it('leaves the plan session alone when the last task of a delivery merges', async () => {
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { requiredChecks: ['lint'] })
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Ship it' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.repository === project.repository)
    await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Only task' }]))
    await endTurn(job, 'Proposed.')
    const [proposal] = (await session(created.id)).plans
    // Its only task is in a direct delivery, so it merges through its own PR
    const [delivery] = await insertDeliveries(t.db, { projectId: project.id, title: 'Ship', reviewMode: 'direct', createdBy: t.actor }).returning()
    await t.db.update(tasks).set({ parentId: delivery!.id }).where(eq(tasks.id, proposal!.tasks[0]!.taskId!))
    await t.request('POST', `/api/reins/sessions/${created.id}/read`)
    await t.request('POST', `/api/reins/plans/${proposal!.id}/approve`)

    // Developer and reviewer runs, then the merge
    await t.orchestrator.scheduler.schedule()
    const dev = (await runner.next('run.assign', m => m.job.role === 'developer' && m.job.projectId === project.id)).job
    const task = await t.request('GET', `/api/tasks/${dev.taskRef}`).then(r => r.json()) as Task
    t.github.setBranch(project.repository, dev.branch!, 'abc123')
    await runner.call(dev.runId, dev.leaseEpoch, 'attach_evidence', { criterionId: task.acceptanceCriteria[0]!.id, kind: 'text', fileName: 'n.txt', contentType: 'text/plain', dataBase64: Buffer.from('x').toString('base64') })
    await runner.call(dev.runId, dev.leaseEpoch, 'report_outcome', { outcome: 'pr_opened', note: 'Did the work', summary: 'Done', headSha: 'abc123' })
    await t.orchestrator.scheduler.schedule()
    const review = (await runner.next('run.assign', m => m.job.role === 'reviewer' && m.job.taskId === task.id)).job
    await runner.call(review.runId, review.leaseEpoch, 'report_outcome', { outcome: 'approved', summary: 'Good', criteria: [{ criterionId: task.acceptanceCriteria[0]!.id, met: true, note: '' }] })
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    await t.mergePass()
    expect((await t.request('GET', `/api/tasks/${dev.taskRef}`).then(r => r.json()) as Task).status).toBe('merged')

    // Merged work isn't handed back to the PM: no turn, nothing unread
    await t.orchestrator.scheduler.schedule()
    expect((await t.db.select().from(turns).where(eq(turns.conversationId, created.id))).map(r => r.id)).toEqual([job.runId])
    expect((await session(created.id)).unread).toBe(false)
  })

  // Each Draft belongs to a Plan session, so it's listed on the Plan tab
  // even before its plan is approved (D10)
  describe('drafts by session', () => {
    async function proposeIn(project: { id: string }, text: string, tasksIn: Parameters<typeof plan>[0]) {
      const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text }).then(r => r.json()) as PlanSessionDetail
      const job = await runner.nextTurn(m => m.planSessionId === created.id)
      const result = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan(tasksIn))
      expect(result).toMatchObject({ ok: true })
      await endTurn(job, 'Proposed.')
      return { session: created, job, planId: (result as { result: { planId: string } }).result.planId }
    }
    const getTask = async (ref: string) => t.request('GET', `/api/tasks/${ref}`).then(r => r.json()) as Promise<Task>
    const drafts = async (slug: string) => t.request('GET', `/api/projects/${slug}/drafts`).then(r => r.json()) as Promise<DraftSession[]>
    const lastTaskEvent = (taskId: string) => t.events.filter(e => e.type === 'task.updated' && e.task.id === taskId).at(-1) as { task: Task } | undefined
    const lastDraftsEvent = (projectId: string) => t.events.filter(e => e.type === 'plan.drafts' && e.projectId === projectId).at(-1) as { sessions: DraftSession[] } | undefined

    async function pausedProject() {
      const project = await t.createProject()
      await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
      return project
    }

    it('gives a Draft the session that proposed it, in task detail and live task events, and null once it leaves Draft', async () => {
      const project = await pausedProject()
      const backlog = await t.createTask(project.slug, { title: 'Already here' })
      const a = await proposeIn(project, 'Plan search', [{ title: 'Search box' }])
      const [item] = (await session(a.session.id)).plans[0]!.tasks
      const draft = await getTask(item!.ref!)
      expect(draft).toMatchObject({ status: 'draft', draftSession: { id: a.session.id, title: 'Plan search' } })
      expect(lastTaskEvent(draft.id)?.task).toMatchObject({ draftSession: { id: a.session.id, title: 'Plan search' } })
      expect(await getTask(backlog.ref)).toMatchObject({ status: 'backlog', draftSession: null })

      expect((await t.request('POST', `/api/reins/plans/${a.planId}/approve`, { to: 'backlog' })).status).toBe(200)
      expect(await getTask(draft.ref)).toMatchObject({ status: 'backlog', draftSession: null })
      expect(lastTaskEvent(draft.id)?.task).toMatchObject({ status: 'backlog', draftSession: null })
    })

    it('moves a Draft to the session whose plan revises it by ref, and back when that plan is discarded', async () => {
      const project = await pausedProject()
      const a = await proposeIn(project, 'Plan search', [{ title: 'Search box' }, { title: 'Search results' }])
      const [box, results] = (await session(a.session.id)).plans[0]!.tasks
      const b = await proposeIn(project, 'Refine search', [{ ref: box!.ref!, title: 'Search box with filters' }])

      expect(await getTask(box!.ref!)).toMatchObject({ status: 'draft', title: 'Search box', draftSession: { id: b.session.id, title: 'Refine search' } })
      expect(lastTaskEvent(box!.taskId!)?.task).toMatchObject({ draftSession: { id: b.session.id } })
      expect(await getTask(results!.ref!)).toMatchObject({ draftSession: { id: a.session.id } })
      expect(await drafts(project.slug)).toMatchObject([
        { sessionId: b.session.id, title: 'Refine search', planStatus: 'proposed', drafts: [{ ref: box!.ref, title: 'Search box' }] },
        { sessionId: a.session.id, title: 'Plan search', planStatus: 'proposed', drafts: [{ ref: results!.ref }] }
      ])

      // Discarding B only un-stages its revision: the Draft goes back to A
      const discarded = await t.request('POST', `/api/reins/plans/${b.planId}/discard`)
      expect(discarded.status).toBe(200)
      expect(await discarded.json() as Plan).toMatchObject({ status: 'discarded' })
      expect(await getTask(box!.ref!)).toMatchObject({ status: 'draft', title: 'Search box', draftSession: { id: a.session.id } })
      expect(lastTaskEvent(box!.taskId!)?.task).toMatchObject({ draftSession: { id: a.session.id } })
      expect((await session(b.session.id)).status).toBe('none')
      expect(await drafts(project.slug)).toMatchObject([{ sessionId: a.session.id, drafts: [{ ref: box!.ref }, { ref: results!.ref }] }])
    })

    it('lists drafts grouped by session, newest session first, and drops them when a plan is approved or discarded', async () => {
      const project = await pausedProject()
      expect(await drafts(project.slug)).toEqual([])
      const a = await proposeIn(project, 'Plan search', [{ title: 'Search box', type: 'bug', priority: 'high' }, { title: 'Search results', priority: 'low' }])
      const b = await proposeIn(project, 'Plan login', [{ title: 'Login form', type: 'spike', priority: 'urgent' }])
      const c = await proposeIn(project, 'Plan export', [{ title: 'CSV export' }])
      const refs = async (id: string) => (await session(id)).plans[0]!.tasks.map(x => x.ref!)
      const [box, results] = await refs(a.session.id)
      const [login] = await refs(b.session.id)
      const [csv] = await refs(c.session.id)

      const listed = await drafts(project.slug)
      expect(listed).toEqual([
        { sessionId: c.session.id, title: 'Plan export', updatedAt: expect.any(String), planStatus: 'proposed', drafts: [{ taskId: expect.any(String), ref: csv, title: 'CSV export', type: 'task', priority: 'medium' }] },
        { sessionId: b.session.id, title: 'Plan login', updatedAt: expect.any(String), planStatus: 'proposed', drafts: [{ taskId: expect.any(String), ref: login, title: 'Login form', type: 'spike', priority: 'urgent' }] },
        {
          sessionId: a.session.id,
          title: 'Plan search',
          updatedAt: expect.any(String),
          planStatus: 'proposed',
          drafts: [
            { taskId: expect.any(String), ref: box, title: 'Search box', type: 'bug', priority: 'high' },
            { taskId: expect.any(String), ref: results, title: 'Search results', type: 'task', priority: 'low' }
          ]
        }
      ])
      // Sent when the plan was proposed, before the turn ended and moved the session's updatedAt
      const withoutTime = (groups: DraftSession[] | undefined) => groups?.map(g => ({ ...g, updatedAt: null }))
      expect(withoutTime(lastDraftsEvent(project.id)?.sessions)).toEqual(withoutTime(listed))

      // Approving moves A's Drafts on; the live event carries the new list
      expect((await t.request('POST', `/api/reins/plans/${a.planId}/approve`, { to: 'backlog' })).status).toBe(200)
      expect((await drafts(project.slug)).map(g => g.sessionId)).toEqual([c.session.id, b.session.id])
      expect(lastDraftsEvent(project.id)?.sessions.map(g => g.sessionId)).toEqual([c.session.id, b.session.id])

      // Discarding deletes B's Drafts outright (D10)
      const loginId = (await session(b.session.id)).plans[0]!.tasks[0]!.taskId!
      expect((await t.request('POST', `/api/reins/plans/${b.planId}/discard`)).status).toBe(200)
      expect((await drafts(project.slug)).map(g => g.sessionId)).toEqual([c.session.id])
      expect(lastDraftsEvent(project.id)?.sessions.map(g => g.sessionId)).toEqual([c.session.id])
      expect(t.events).toContainEqual({ type: 'task.deleted', taskId: loginId, projectId: project.id })
      expect((await t.request('GET', `/api/tasks/${login}`)).status).toBe(404)
      // Only a proposed plan can be discarded
      expect((await t.request('POST', `/api/reins/plans/${b.planId}/discard`)).status).toBe(409)
      expect((await t.request('POST', `/api/reins/plans/${a.planId}/discard`)).status).toBe(409)
    })

    it('starts the next version afresh after a discard', async () => {
      const project = await pausedProject()
      const a = await proposeIn(project, 'Plan search', [{ title: 'Search box' }])
      expect((await t.request('POST', `/api/reins/plans/${a.planId}/discard`)).status).toBe(200)
      await t.request('POST', `/api/reins/sessions/${a.session.id}/messages`, { text: 'Try again' })
      const job = await runner.nextTurn(m => m.planSessionId === a.session.id && m.runId !== a.job.runId)
      expect(await runner.call(job.runId, job.leaseEpoch, 'propose_plan', plan([{ title: 'Search box' }]))).toMatchObject({ ok: true, result: { version: 2, tasks: [{ key: 't1', change: 'added' }] } })
      await endTurn(job, 'Proposed.')
      const plans = (await session(a.session.id)).plans
      expect(plans.map(p => p.status)).toEqual(['discarded', 'proposed'])
      expect(await drafts(project.slug)).toMatchObject([{ sessionId: a.session.id, drafts: [{ title: 'Search box' }] }])
    })
  })
})
