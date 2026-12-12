import type { Inbox, PlanSessionDetail, Task } from '@corral/contracts'
import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'
import { insertDeliveries } from './test-deliveries.ts'

// Real HTTP and fenced runner tool requests against an isolated database.
describe('global and project Plan sessions', () => {
  let t: TestApp
  let runner: FakeRunner
  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
  })
  afterAll(async () => {
    runner?.close()
    await t?.close()
  })
  async function request(method: string, path: string, body?: unknown) {
    const response = await t.request(method, `/api${path}`, body)
    expect(response.ok).toBe(true)
    return response.json() as Promise<unknown>
  }
  function call(job: TurnJob, tool: Parameters<FakeRunner['call']>[2], input: unknown) {
    return runner.call(job.runId, job.leaseEpoch, tool, input)
  }
  async function finish(job: TurnJob, reply: string) {
    runner.send({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events: [{ type: 'message', text: reply }] })
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await expect.poll(async () => {
      const session = await t.request('GET', `/api/reins/sessions/${job.planSessionId}`).then(r => r.json()) as PlanSessionDetail
      return session.activeRunId === null && session.messages.some(m => m.text === reply)
    }).toBe(true)
  }

  it('proposes drafts for an explicit project and discards only its own drafts on close', async () => {
    const project = await t.createProject({ name: 'Plan destination', repository: 'fixture/drafts' })
    await request('PATCH', `/projects/${project.slug}`, { paused: true })
    const existing = await t.createTask(project.slug)
    const session = await request('POST', '/reins/sessions', { projectId: null, text: 'Plan for another project' }) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    const proposal = await call(job, 'propose_plan', {
      project: project.slug, title: 'A global plan',
      tasks: [{ key: 'one', title: 'New draft', type: 'task', description: 'Build a screen', acceptanceCriteria: ['The screen opens'] }]
    })
    expect(proposal).toMatchObject({ ok: true })
    const detail = await request('GET', `/reins/sessions/${session.id}`) as PlanSessionDetail
    expect(detail.plans[0]?.projectId).toBe(project.id)
    const draftId = detail.plans[0]!.tasks[0]!.taskId!
    await finish(job, 'The plan is ready for review.')
    await request('POST', `/reins/sessions/${session.id}/close`)
    expect((await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, draftId)))[0]?.deletedAt).not.toBeNull()
    expect((await t.db.select().from(schema.tasks).where(eq(schema.tasks.id, existing.id)))[0]?.deletedAt).toBeNull()
  })

  it('confirms delete_task on the named project from a global session', async () => {
    const project = await t.createProject({ name: 'Confirm target', repository: 'fixture/confirm' })
    await request('PATCH', `/projects/${project.slug}`, { paused: true })
    const task = await t.createTask(project.slug, { title: 'Delete me' })
    const session = await request('POST', '/reins/sessions', { text: 'Tidy the board' }) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    const proposal = await call(job, 'delete_task', { project: project.slug, taskRef: task.ref })
    expect(proposal).toMatchObject({ ok: true, result: { confirmationPending: true } })
    const { actionId } = (proposal as { result: { actionId: string } }).result
    await finish(job, 'Waiting for your confirmation.')
    expect(await request('POST', `/reins/sessions/${session.id}/actions/${actionId}`, { decision: 'confirm' })).toMatchObject({ pendingAction: { status: 'confirmed', input: { project: project.slug } } })
    expect((await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}`)).status).toBe(404)
    // Factory audits the confirmed call as the tool's, in the named project
    const [confirmed] = await t.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'pm.tool_called'), eq(schema.auditLog.projectId, project.id)))
    expect(confirmed).toMatchObject({ detail: { tool: 'delete_task', ok: true } })
  })

  it('scopes the added task and delivery tools globally and across project sessions', async () => {
    const a = await t.createProject({ name: 'Editing default', repository: 'fixture/edit-default' })
    const b = await t.createProject({ name: 'Editing override', repository: 'fixture/edit-override' })
    for (const project of [a, b]) await request('PATCH', `/projects/${project.slug}`, { paused: true })
    const global = await request('POST', '/reins/sessions', { text: 'Manage tasks globally' }) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === global.id)
    const created = await call(job, 'create_task', { project: b.slug, title: 'Global task', type: 'task', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Show the screen' }] }] }, acceptanceCriteria: ['The screen opens'] })
    expect(created).toMatchObject({ ok: true, result: { projectId: b.id } })
    const task = (created as { result: Task }).result
    expect(await call(job, 'update_task', { project: b.slug, taskRef: task.ref, title: 'Updated globally' })).toMatchObject({ ok: true, result: { title: 'Updated globally', projectId: b.id } })
    const [delivery] = await insertDeliveries(t.db, { projectId: b.id, title: 'Delivery to edit', createdBy: t.actor }).returning()
    if (!delivery) throw new Error('Delivery fixture was not created')
    expect(await call(job, 'update_parent', { project: b.slug, parentId: delivery.id, title: 'Edited globally' })).toMatchObject({ ok: true, result: { title: 'Edited globally', projectId: b.id } })
    const move = await call(job, 'move_task', { project: b.slug, taskRef: task.ref, transition: { type: 'approve' } })
    expect(move).toMatchObject({ ok: true, result: { confirmationPending: true } })
    await finish(job, 'Confirm the board move.')
    const actionId = (move as { result: { actionId: string } }).result.actionId
    expect(await request('POST', `/reins/sessions/${global.id}/actions/${actionId}`, { decision: 'confirm' })).toMatchObject({ pendingAction: { status: 'confirmed', input: { project: b.slug } } })
    expect(await request('GET', `/projects/${b.slug}/tasks/${task.number}`)).toMatchObject({ projectId: b.id, status: 'ready' })

    const session = await request('POST', '/reins/sessions', { projectId: a.id, text: 'Edit both projects' }) as PlanSessionDetail
    const projectJob = await runner.nextTurn(m => m.planSessionId === session.id)
    const defaultTask = await call(projectJob, 'create_task', { title: 'Default task', type: 'task' })
    const otherTask = await call(projectJob, 'create_task', { project: b.slug, title: 'Other task', type: 'task' })
    expect(defaultTask).toMatchObject({ ok: true, result: { projectId: a.id } })
    expect(otherTask).toMatchObject({ ok: true, result: { projectId: b.id } })
    expect(await call(projectJob, 'update_task', { taskRef: (defaultTask as { result: Task }).result.ref, title: 'Default edit' })).toMatchObject({ ok: true, result: { projectId: a.id, title: 'Default edit' } })
    expect(await call(projectJob, 'update_task', { project: b.slug, taskRef: (otherTask as { result: Task }).result.ref, title: 'Other edit' })).toMatchObject({ ok: true, result: { projectId: b.id, title: 'Other edit' } })
    expect(await call(projectJob, 'update_parent', { project: b.slug, parentId: delivery.id, title: 'Edited from another project' })).toMatchObject({ ok: true, result: { projectId: b.id } })
    await finish(projectJob, 'Both projects edited.')
  })

  it('runs factory tools without a project and removes a project from a global session', async () => {
    const project = await t.createProject({ name: 'Remove me', repository: 'fixture/remove' })
    const session = await request('POST', '/reins/sessions', { text: 'Clean up' }) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    expect(await call(job, 'get_status', {})).toMatchObject({ ok: true })
    expect(await call(job, 'list_projects', {})).toMatchObject({ ok: true })
    expect(await call(job, 'list_inbox', {})).toMatchObject({ ok: true })
    // Juno's turn is Reins', not one of Factory's runs (D36)
    expect(await call(job, 'get_run', { runId: job.runId })).toMatchObject({ ok: false, error: expect.any(String) })
    expect(await call(job, 'message_run', { runId: job.runId, text: 'Hello' })).toMatchObject({ ok: false, error: expect.any(String) })
    const proposal = await call(job, 'delete_project', { project: project.slug })
    expect(proposal).toMatchObject({ ok: true, result: { confirmationPending: true } })
    const { actionId } = (proposal as { result: { actionId: string } }).result
    await finish(job, 'Waiting for your confirmation.')
    expect(await request('POST', `/reins/sessions/${session.id}/actions/${actionId}`, { decision: 'confirm' })).toMatchObject({ pendingAction: { status: 'confirmed' } })
    expect((await t.request('GET', `/api/projects/${project.slug}`)).status).toBe(404)
  })

  it('labels factory activity from surviving global sessions and keeps the conversation link', async () => {
    const session = await request('POST', '/reins/sessions', { text: 'Check the factory' }) as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    for (const tool of ['get_status', 'list_projects', 'list_inbox'] as const) {
      expect(await call(job, tool, {})).toMatchObject({ ok: true })
    }
    const inbox = await request('GET', '/inbox') as Inbox
    const activity = inbox.activity.filter(item => item.type === 'activity' && item.body?.includes(`/chat/${session.id}`))
    expect(activity).toHaveLength(3)
    for (const item of activity) {
      expect(item).toMatchObject({ project: { slug: '' }, sender: { role: 'pm' }, taskRef: null })
    }
    await finish(job, 'The factory status is available.')
  })

  it('requires explicit projects globally, defaults project threads, and preserves history', async () => {
    const a = await t.createProject({ name: 'Test app', prefix: 'TA', repository: 'cormacrw/test-app' })
    const b = await t.createProject({ name: 'Other test app', prefix: 'TB', repository: 'fixture/other' })
    await request('PATCH', `/projects/${a.slug}`, { paused: true })
    await request('PATCH', `/projects/${b.slug}`, { paused: true })
    const taskA = await t.createTask(a.slug, { title: 'Board A' })
    const taskB = await t.createTask(b.slug, { title: 'Board B' })
    const global = await request('POST', '/reins/sessions', { text: 'Show me the boards' }) as PlanSessionDetail
    expect(global.projectId).toBeNull()
    const job = await runner.nextTurn(m => m.planSessionId === global.id)
    expect(job).toMatchObject({ repository: '', defaultBranch: '' })
    expect(job.start.workspace).toEqual({ kind: 'scratch' })
    expect(await call(job, 'list_tasks', { project: a.slug })).toMatchObject({ ok: true, result: { project: { prefix: 'TA' }, tasks: [{ ref: taskA.ref }] } })
    // Factory's tools check their input before the project, so only a call
    // that is otherwise complete is refused for having none (D36)
    for (const tool of ['list_tasks', 'get_task', 'propose_plan', 'flag_stale_docs', 'get_design', 'get_attachment', 'delete_task', 'create_task', 'update_task', 'move_task', 'approve_task', 'update_parent'] as const) {
      expect(await call(job, tool, {})).toMatchObject({ ok: false })
    }
    expect(await call(job, 'list_tasks', {})).toMatchObject({ ok: false, error: expect.stringContaining('project') })
    expect(await call(job, 'get_task', { taskRef: taskA.ref })).toMatchObject({ ok: false, error: expect.stringContaining('project') })
    expect(await call(job, 'delete_task', { taskRef: taskA.ref })).toMatchObject({ ok: false, error: expect.stringContaining('project') })
    expect(await call(job, 'list_tasks', { project: 'missing' })).toMatchObject({ ok: false, error: expect.stringContaining('missing') })
    expect(await call(job, 'ask_question', { question: 'Which board next?' })).toMatchObject({ ok: true })
    await finish(job, 'I checked the Test app board.')
    expect((await t.db.select().from(schema.turns).where(eq(schema.turns.id, job.runId)))[0]).toMatchObject({ state: 'ended', error: null })
    expect(await request('GET', '/reins/attention')).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: global.id, project: null })]))
    await request('POST', `/reins/sessions/${global.id}/messages`, { text: 'Continue' })
    const followup = await runner.nextTurn(m => m.planSessionId === global.id)
    expect(followup.start.workspace).toEqual({ kind: 'scratch' })
    await finish(followup, 'Still global.')

    const project = await request('POST', '/reins/sessions', { projectId: a.id, text: 'Show this board' }) as PlanSessionDetail
    const projectJob = await runner.nextTurn(m => m.planSessionId === project.id)
    expect(await call(projectJob, 'list_tasks', {})).toMatchObject({ ok: true, result: { tasks: [{ ref: taskA.ref }] } })
    expect(await call(projectJob, 'get_task', { taskRef: taskA.ref })).toMatchObject({ ok: true, result: { title: 'Board A' } })
    expect(await call(projectJob, 'list_tasks', { project: b.slug })).toMatchObject({ ok: true, result: { project: { prefix: 'TB' }, tasks: [{ ref: taskB.ref }] } })
    expect(await call(projectJob, 'get_task', { project: b.slug, taskRef: taskB.ref })).toMatchObject({ ok: true, result: { title: 'Board B' } })
    expect(await call(projectJob, 'flag_stale_docs', { project: b.slug, title: 'Update docs', description: 'Document the current behaviour' })).toMatchObject({ ok: true })
    await finish(projectJob, 'Both boards checked.')
    expect(await request('GET', `/reins/sessions/${project.id}`)).toMatchObject({ projectId: a.id, messages: [expect.objectContaining({ text: 'Show this board' }), expect.objectContaining({ text: 'Both boards checked.' })] })
    expect(await request('GET', '/reins/sessions')).toEqual(expect.arrayContaining([expect.objectContaining({ id: global.id, projectId: null }), expect.objectContaining({ id: project.id, projectId: a.id })]))

    await request('POST', `/reins/sessions/${global.id}/close`)
    expect((await t.db.select().from(schema.conversations).where(eq(schema.conversations.id, project.id)))[0]?.projectId).toBe(a.id)
  })
})
