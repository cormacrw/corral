import type { Inbox, PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

const { agents, auditLog, messages: conversationMessages, conversations, plans, planDeliveries, planTasks, tasks } = schema

describe('Chat threads stay out of the Inbox', () => {
  let t: TestApp
  let runner: FakeRunner

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(agents).set({ concurrency: 50 }).where(eq(agents.role, 'pm'))
    runner = await FakeRunner.connect(t.server!.url)
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  const inbox = async () => t.request('GET', '/api/inbox').then(r => r.json()) as Promise<Inbox>
  const sessionDetail = async (id: string) => t.request('GET', `/api/reins/sessions/${id}`).then(r => r.json()) as Promise<PlanSessionDetail>

  const now = Date.now()
  const at = (minutes: number) => new Date(now - minutes * 60_000)

  async function endTurn(job: TurnJob, reply: string) {
    runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: reply }] })
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => (await t.request('GET', `/api/reins/sessions/${job.planSessionId}`).then(r => r.json()) as PlanSessionDetail).activeRunId).toBeNull()
  }

  it('orders task decisions by arrival and excludes questions, plans and unread replies in Chat', async () => {
    const project = await t.createProject()
    const session = async (title: string, minutes: number, values: Partial<typeof conversations.$inferInsert> = {}) => {
      const [row] = await t.db.insert(conversations).values({ projectId: project.id, title, createdBy: t.actor, updatedAt: at(minutes), ...values }).returning()
      return row!
    }
    const idleOld = await session('Idle, old', 50)
    await t.db.insert(conversationMessages).values({ sessionId: idleOld.id, role: 'pm', kind: 'message', text: 'Seen already.', createdAt: at(50) })
    await session('Idle, new', 5)
    // Touched after the reply arrived: it's still dated by the reply
    const unread = await session('Unread reply', 1, { unread: true })
    await t.db.insert(conversationMessages).values({ sessionId: unread.id, role: 'pm', kind: 'message', text: 'Finished investigating.', createdAt: at(40) })
    const question = await session('Question', 2)
    await t.db.insert(conversationMessages).values({ sessionId: question.id, role: 'pm', kind: 'question', text: 'Magic links too?', recommendation: 'Email only', options: ['Email only', 'Include magic links'], createdAt: at(30) })
    const approval = await session('Needs approval', 3)
    const [plan] = await t.db.insert(plans).values({ sessionId: approval.id, projectId: project.id, version: 2, title: 'Search', summary: 'Find tasks quickly', createdAt: at(10) }).returning()
    await t.db.insert(conversationMessages).values({ sessionId: approval.id, role: 'pm', kind: 'message', text: 'Plan v2', planId: plan!.id, createdAt: at(10) })
    const [delivery] = await insertDeliveries(t.db, { projectId: project.id, title: 'Search', createdBy: t.actor }).returning()
    await t.db.insert(planDeliveries).values({ planId: plan!.id, parentId: delivery!.id, key: 'search', position: 0 })
    await t.db.insert(planTasks).values([
      { planId: plan!.id, key: 'index', position: 0, change: 'added' },
      { planId: plan!.id, key: 'ui', position: 1, change: 'unchanged' },
      { planId: plan!.id, key: 'filters', position: 2, change: 'removed' }
    ])
    await session('Closed', 1, { closedAt: at(1), unread: true })
    // With no transition into Blocked on record, the task's updatedAt stands in
    const blocked = await t.createTask(project.slug, { title: 'Blocked task' })
    await t.db.update(tasks).set({ status: 'blocked', statusReason: 'Which API?', updatedAt: at(20) }).where(eq(tasks.id, blocked.id))
    // Dated by its transition into Human review, not by later updates that keep the status
    const review = await t.createTask(project.slug, { title: 'Review task' })
    await t.db.update(tasks).set({ status: 'human_review', updatedAt: at(0) }).where(eq(tasks.id, review.id))
    await t.db.insert(auditLog).values([
      { projectId: project.id, taskId: review.id, actor: t.actor, action: 'task.transition', detail: { event: 'review_approved', from: 'in_review', to: 'human_review' }, createdAt: at(15) },
      { projectId: project.id, taskId: review.id, actor: t.actor, action: 'task.transition', detail: { event: 'head_moved', from: 'human_review', to: 'human_review' }, createdAt: at(4) }
    ])

    const order = ['Review task', 'Blocked task']
    const before = await inbox()
    const mine = before.needsYou.filter(i => i.project?.id === project.id)
    expect(mine.map(i => i.subject)).toEqual(order)
    expect(before.needsYou.map(i => i.at)).toEqual([...before.needsYou.map(i => i.at)].sort().reverse())
    expect(mine.map(i => i.at)).toEqual([at(15), at(20)].map(d => d.toISOString()))

    expect(before.count).toBe(before.needsYou.length)
    expect([...before.activity, ...before.resolved].some(i => (i as { type: string }).type === 'plan_thread')).toBe(false)

    // Reading changes nothing listed or counted, here or on a waiting thread
    await t.request('POST', `/api/reins/sessions/${unread.id}/read`)
    expect(t.events.at(-1)).toMatchObject({ type: 'plan.session', session: { id: unread.id, unread: false }, markedRead: true })
    await t.request('POST', `/api/reins/sessions/${question.id}/read`)
    const after = await inbox()
    expect(after.count).toBe(before.count)
    expect(after.needsYou.filter(i => i.project?.id === project.id).map(i => i.subject)).toEqual(order)
    await t.db.delete(conversations).where(eq(conversations.id, idleOld.id))
  })

  it('keeps a question in Chat after the PM closes its turn until the human answers', async () => {
    const before = await inbox()
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan it' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    await t.runStarted(runner, job, 'sess-q')
    await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Fuzzy matching?' })
    await endTurn(job, 'Over to you.')
    expect(await sessionDetail(created.id)).toMatchObject({ status: 'question' })
    expect((await inbox()).needsYou).toEqual(before.needsYou)
    expect((await inbox()).count).toBe(before.count)

    await t.request('POST', `/api/reins/sessions/${created.id}/read`)
    expect(await sessionDetail(created.id)).toMatchObject({ status: 'question', unread: false })
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Yes' })).status).toBe(201)
    expect(await sessionDetail(created.id)).toMatchObject({ status: 'none' })
  })

  it('keeps a failed PM turn actionable, read or not, until the human messages the session', async () => {
    const { count } = await inbox()
    const project = await t.createProject()
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan it' }).then(r => r.json()) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 1 }, headSha: null })
    await expect.poll(async () => (await t.request('GET', `/api/reins/sessions/${created.id}`).then(r => r.json()) as PlanSessionDetail).status).toBe('failed')
    expect((await inbox()).needsYou.some(i => i.id === created.id)).toBe(false)

    await t.request('POST', `/api/reins/sessions/${created.id}/read`)
    expect(await sessionDetail(created.id)).toMatchObject({ status: 'failed', unread: false })
    expect((await inbox()).count).toBe(count)

    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'Try again' })).status).toBe(201)
    expect(await sessionDetail(created.id)).toMatchObject({ status: 'none' })
    expect((await inbox()).count).toBe(count)
  })

  it('rejects a human message with question fields, at the start and in a thread', async () => {
    const project = await t.createProject()
    const start = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan it', recommendation: 'Yes' })
    expect(start.status).toBe(400)
    const [row] = await t.db.insert(conversations).values({ projectId: project.id, title: 'Rejected', createdBy: t.actor }).returning()
    for (const fields of [{ recommendation: 'Yes' }, { options: ['Yes', 'No'] }]) {
      const res = await t.request('POST', `/api/reins/sessions/${row!.id}/messages`, { text: 'Hello', ...fields })
      expect(res.status).toBe(400)
    }
    expect(await t.db.select().from(conversationMessages).where(eq(conversationMessages.sessionId, row!.id))).toEqual([])
  })

  it('distinguishes pending questions and plans from ordinary replies in Chat', async () => {
    const project = await t.createProject()
    const session = async (title: string, values: Partial<typeof conversations.$inferInsert> = {}) => {
      const [row] = await t.db.insert(conversations).values({ projectId: project.id, title, createdBy: t.actor, ...values }).returning()
      return row!
    }
    const question = await session('A question')
    await t.db.insert(conversationMessages).values({ sessionId: question.id, role: 'pm', kind: 'question', text: 'Which one?' })
    const approval = await session('A plan')
    const [plan] = await t.db.insert(plans).values({ sessionId: approval.id, projectId: project.id, version: 1, title: 'The plan' }).returning()
    // A proposed plan outranks a question after it
    await t.db.insert(conversationMessages).values({ sessionId: approval.id, role: 'pm', kind: 'question', text: 'Also this?' })
    const unread = await session('Only unread', { unread: true })
    await t.db.insert(conversationMessages).values({ sessionId: unread.id, role: 'pm', kind: 'message', text: 'Done.' })
    const answered = await session('Answered')
    await t.db.insert(conversationMessages).values([
      { sessionId: answered.id, role: 'pm', kind: 'question', text: 'Which one?', createdAt: at(2) },
      { sessionId: answered.id, role: 'human', kind: 'message', text: 'This one', createdAt: at(1) }
    ])

    expect(await sessionDetail(question.id)).toMatchObject({ status: 'question' })
    expect(await sessionDetail(approval.id)).toMatchObject({ status: 'needs_approval', plans: [{ id: plan!.id }] })
    expect(await sessionDetail(unread.id)).toMatchObject({ status: 'none', unread: true })
    expect(await sessionDetail(answered.id)).toMatchObject({ status: 'none' })
  })

  it('reads a failure from the last message alone, and a question until the human writes', async () => {
    const project = await t.createProject()
    const thread = async (...messages: Pick<typeof conversationMessages.$inferInsert, 'role' | 'kind'>[]) => {
      const [row] = await t.db.insert(conversations).values({ projectId: project.id, title: 'Thread', createdBy: t.actor }).returning()
      await t.db.insert(conversationMessages).values(messages.map((m, i) => ({ ...m, sessionId: row!.id, text: 'Text', createdAt: at(messages.length - i) })))
      const { status } = await t.request('GET', `/api/reins/sessions/${row!.id}`).then(r => r.json()) as PlanSessionDetail
      return { status, listed: (await inbox()).needsYou.some(i => i.id === row!.id) }
    }
    const human = { role: 'human', kind: 'message' } as const
    const reply = { role: 'pm', kind: 'message' } as const
    const failure = { role: 'pm', kind: 'error' } as const
    const question = { role: 'pm', kind: 'question' } as const

    expect(await thread(human, failure)).toEqual({ status: 'failed', listed: false })
    expect(await thread(human, failure, reply)).toEqual({ status: 'none', listed: false })
    expect(await thread(human, question, reply)).toEqual({ status: 'question', listed: false })
    expect(await thread(human, question, failure)).toEqual({ status: 'failed', listed: false })
    expect(await thread(human, question, failure, reply)).toEqual({ status: 'question', listed: false })
    expect(await thread(failure, human)).toEqual({ status: 'none', listed: false })
  })

  it('reads historical rows from before the constraints, showing a human row as a plain message', async () => {
    const project = await t.createProject()
    const [row] = await t.db.insert(conversations).values({ projectId: project.id, title: 'Old thread', createdBy: t.actor }).returning()
    // Rows written before the constraints: the migration leaves them unchecked
    await t.db.execute(sql`alter table messages drop constraint messages_role_kind, drop constraint messages_question_fields`)
    await t.db.insert(conversationMessages).values([
      { sessionId: row!.id, role: 'human', kind: 'question' as 'message', text: 'Old human', recommendation: 'Stale', options: ['Stale'], createdAt: at(4) },
      { sessionId: row!.id, role: 'pm', kind: 'retired' as 'message', text: 'Old PM kind', recommendation: 'Stale', createdAt: at(3) },
      { sessionId: row!.id, role: 'pm', kind: 'question', text: 'Old question', options: ['A', 'B'], createdAt: at(2) },
      { sessionId: row!.id, role: 'pm', kind: 'error', text: 'Old error', createdAt: at(1) },
      { sessionId: row!.id, role: 'human', kind: 'question' as 'message', text: 'Old answer', createdAt: at(0) }
    ])
    await t.db.execute(sql`alter table messages add constraint messages_role_kind check ((role = 'human' and kind = 'message') or (role = 'pm' and kind in ('message', 'question', 'error'))) not valid, add constraint messages_question_fields check (kind = 'question' or (recommendation is null and options is null)) not valid`)

    const res = await t.request('GET', `/api/reins/sessions/${row!.id}`)
    expect(res.status).toBe(200)
    const detail = await res.json() as PlanSessionDetail
    expect(detail.messages.map(({ role, kind, text, recommendation, options }) => ({ role, kind, text, recommendation, options }))).toEqual([
      { role: 'human', kind: 'message', text: 'Old human', recommendation: null, options: null },
      { role: 'pm', kind: 'message', text: 'Old PM kind', recommendation: null, options: null },
      { role: 'pm', kind: 'question', text: 'Old question', recommendation: null, options: ['A', 'B'] },
      { role: 'pm', kind: 'error', text: 'Old error', recommendation: null, options: null },
      { role: 'human', kind: 'message', text: 'Old answer', recommendation: null, options: null }
    ])
    // A human row flagged as a question is an answer, not a waiting question
    expect(detail.status).toBe('none')
    expect((await inbox()).needsYou.find(i => i.id === row!.id)).toBeUndefined()
  })

  it('follows a session through a question, a plan, approval (which closes it) and a new message, with a plan.session event at each step', async () => {
    const project = await t.createProject()
    const thread = async (id: string) => (await inbox()).needsYou.find(i => i.id === id)
    const counted = (await inbox()).count
    const lastEvent = (from: number, id: string) => t.events.slice(from).findLast(e => e.type === 'plan.session' && e.session.id === id)

    let mark = t.events.length
    const created = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan search' }).then(r => r.json()) as PlanSessionDetail
    // A new session is absent while Juno works
    expect(lastEvent(mark, created.id)).toBeDefined()
    expect(await thread(created.id)).toBeUndefined()
    const job = await runner.nextTurn(m => m.planSessionId === created.id)
    await t.runStarted(runner, job, 'sess-1')

    mark = t.events.length
    expect(await runner.call(job.runId, job.leaseEpoch, 'ask_question', { question: 'Fuzzy matching?' })).toMatchObject({ ok: true })
    expect(lastEvent(mark, created.id)).toMatchObject({ session: { status: 'question' } })
    expect(await thread(created.id)).toBeUndefined()

    mark = t.events.length
    const proposed = await runner.call(job.runId, job.leaseEpoch, 'propose_plan', { title: 'Search', summary: 'A search box', tasks: [{ key: 't1', title: 'Search box', description: 'Build it', type: 'task', acceptanceCriteria: ['It searches'], dependsOn: [] }] }) as { ok: true, result: { planId: string } }
    expect(proposed).toMatchObject({ ok: true })
    expect(lastEvent(mark, created.id)).toMatchObject({ session: { status: 'needs_approval' } })
    expect(await thread(created.id)).toBeUndefined()

    mark = t.events.length
    await endTurn(job, 'Proposed the plan.')
    expect(lastEvent(mark, created.id)).toMatchObject({ session: { unread: true, activeRunId: null } })
    expect(await thread(created.id)).toBeUndefined()
    expect((await inbox()).count).toBe(counted)

    // Approval closes the session without changing either Inbox tab
    mark = t.events.length
    expect((await t.request('POST', `/api/reins/plans/${proposed.result.planId}/approve`, { to: 'backlog' })).status).toBe(200)
    expect(lastEvent(mark, created.id)).toMatchObject({ session: { closed: true } })
    const closed = await inbox()
    expect(closed.needsYou.some(i => i.id === created.id)).toBe(false)
    expect(closed.resolved.some(i => i.id === created.id)).toBe(false)
    expect(closed.count).toBe(counted)

    // A new message reopens it
    mark = t.events.length
    expect((await t.request('POST', `/api/reins/sessions/${created.id}/messages`, { text: 'One more thing' })).status).toBe(201)
    expect(lastEvent(mark, created.id)).toMatchObject({ session: { closed: false } })
    expect(await thread(created.id)).toBeUndefined()
    const next = await runner.nextTurn(m => m.planSessionId === created.id && m.runId !== job.runId)
    await endTurn(next, 'Noted.')
    // Juno's reply is conversation: Plan shows it unread, the Inbox doesn't list it
    expect(await thread(created.id)).toBeUndefined()
    expect(lastEvent(mark, created.id)).toMatchObject({ session: { unread: true, status: 'none' } })
  })
})
