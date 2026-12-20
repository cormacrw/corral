import type { Inbox, PlanSessionDetail, Project, Task } from '@corral/contracts'
import { databaseFixture } from '@corral/db/testing'
import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { taskBase } from './task-base.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

const { auditLog, tasks } = schema

describe.each(['pglite', 'postgres'] as const)('confirm-required PM actions on %s', (driver) => {
  const pmName = 'Planning agent'
  let t: TestApp
  let runner: FakeRunner
  let job: TurnJob
  let session: PlanSessionDetail
  let slug: string
  let project: Project

  databaseFixture(driver, async () => {
    t = await createTestApp(driver, { listen: true })
    await t.db.update(schema.reinsAgent).set({ name: pmName })
    runner = await FakeRunner.connect(t.server!.url)
    project = await t.createProject({ defaultReviewMode: 'parent' })
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    slug = project.slug
    const response = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Clean up old tasks' })
    session = await response.json() as PlanSessionDetail
    job = await runner.nextTurn(m => m.planSessionId === session.id)
    runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: 'confirmation-session' })
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  async function propose(ref: string) {
    const response = await runner.call(job.runId, job.leaseEpoch, 'delete_task', { taskRef: ref })
    expect(response).toMatchObject({ ok: true, result: { confirmationPending: true } })
    return (response as { result: { actionId: string } }).result.actionId
  }
  const resolve = (id: string, decision: 'confirm' | 'cancel') => t.request('POST', `/api/reins/sessions/${session.id}/actions/${id}`, { decision })
  const detail = async () => (await t.request('GET', `/api/reins/sessions/${session.id}`)).json() as Promise<PlanSessionDetail>

  it('validates before proposing, changes nothing until Confirm, and records both actors and the PM session', async () => {
    const task = await t.createTask(slug, { title: 'Retire the old welcome page' })
    expect(await runner.call(job.runId, job.leaseEpoch, 'delete_task', {})).toMatchObject({ ok: false })
    expect(await runner.call(job.runId, job.leaseEpoch, 'delete_task', { taskRef: 'OTHER-1' })).toMatchObject({ ok: false })
    const id = await propose(task.ref)
    // The card is Reins': Factory's tool, and Factory's binding for Confirm (D36)
    expect((await detail()).messages.find(m => m.id === id)).toMatchObject({ kind: 'confirmation', pendingAction: { status: 'pending', app: 'factory', tool: 'delete_task', summary: expect.stringContaining(task.ref), input: { taskRef: task.ref }, prepared: { targetId: task.id } } })
    expect((await t.request('GET', `/api/projects/${slug}/tasks/${task.number}`)).status).toBe(200)
    // Racing requests and retries run the action once.
    const results = await Promise.all([resolve(id, 'confirm'), resolve(id, 'confirm')])
    expect(results.map(r => r.status)).toEqual([200, 200])
    expect((await resolve(id, 'confirm')).status).toBe(200)
    expect((await t.request('GET', `/api/projects/${slug}/tasks/${task.number}`)).status).toBe(404)
    const deleted = await t.db.select().from(auditLog).where(eq(auditLog.action, 'task.deleted'))
    expect(deleted).toHaveLength(1)
    expect(deleted[0]!.actor).toMatchObject({ kind: 'human', viaPm: { runId: job.runId, sessionId: session.id } })
    // Factory audits the confirmed call as the human's, through Juno's turn
    const confirmed = await t.db.select().from(auditLog).where(eq(auditLog.action, 'pm.tool_called'))
    expect(confirmed).toHaveLength(1)
    expect(confirmed[0]).toMatchObject({ actor: { ...t.actor, viaPm: { sessionId: session.id, runId: job.runId } }, detail: { sessionId: session.id, runId: job.runId, tool: 'delete_task', ok: true, summary: expect.stringContaining(task.ref) } })
    const inbox = await (await t.request('GET', '/api/inbox')).json() as Inbox
    expect(inbox.activity.find(item => item.id === `pm-${confirmed[0]!.id}`)).toMatchObject({
      taskId: null, taskRef: null, project: { slug }, body: expect.stringContaining(`/chat/${session.id}`)
    })
    expect(inbox.activity).toContainEqual(expect.objectContaining({ sender: { name: pmName, role: 'pm' }, body: expect.stringContaining(session.id) }))
  })

  it('keeps soft-deleted task activity without linking to the hidden task', async () => {
    const task = await t.createTask(slug, { title: 'Retire accepted work' })
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, task.id))
    const id = await propose(task.ref)
    expect((await resolve(id, 'confirm')).status).toBe(200)
    const [hidden] = await t.db.select().from(tasks).where(eq(tasks.id, task.id))
    expect(hidden!.deletedAt).not.toBeNull()
    expect((await t.request('GET', `/api/projects/${slug}/tasks/${task.number}`)).status).toBe(404)
    const inbox = await (await t.request('GET', '/api/inbox')).json() as Inbox
    const activity = inbox.activity.filter(item => item.subject.includes(task.ref))
    expect(activity).toHaveLength(1)
    for (const item of activity) expect(item).toMatchObject({ taskId: null, taskRef: null, project: { slug }, body: expect.stringContaining(`/chat/${session.id}`) })
  })

  it('Cancel leaves the target unchanged, says so in the conversation, and cannot subsequently confirm it', async () => {
    const task = await t.createTask(slug, { title: 'Keep this page' })
    const id = await propose(task.ref)
    expect(await (await resolve(id, 'cancel')).json()).toMatchObject({ pendingAction: { status: 'cancelled' } })
    expect(await (await resolve(id, 'confirm')).json()).toMatchObject({ pendingAction: { status: 'cancelled' } })
    expect((await t.request('GET', `/api/projects/${slug}/tasks/${task.number}`)).status).toBe(200)
    expect((await detail()).messages).toContainEqual(expect.objectContaining({ kind: 'action_result', text: expect.stringContaining(task.ref) }))
  })

  it('revalidates deleted and newly immutable targets and persists the card error without running', async () => {
    for (const invalidation of ['deleted', 'merged'] as const) {
      const task = await t.createTask(slug, { title: `Target becomes ${invalidation}` })
      const id = await propose(task.ref)
      if (invalidation === 'deleted') await t.request('DELETE', `/api/projects/${slug}/tasks/${task.number}`)
      else await t.db.update(tasks).set({ status: 'merged' }).where(eq(tasks.id, task.id))
      const before = await t.db.select().from(auditLog).where(eq(auditLog.taskId, task.id))
      expect(await (await resolve(id, 'confirm')).json()).toMatchObject({ pendingAction: { status: 'failed', error: expect.stringContaining(invalidation === 'deleted' ? 'no longer exists' : 'Merged tasks cannot') } })
      const after = await t.db.select().from(auditLog).where(eq(auditLog.taskId, task.id))
      // Nothing ran, so the task's history is as it was; the card says why
      expect(after.length).toBe(before.length)
      const [row] = await t.db.select().from(tasks).where(eq(tasks.id, task.id))
      expect(invalidation === 'deleted' ? !row || row.deletedAt !== null : row!.status === 'merged' && row!.deletedAt === null).toBe(true)
      expect((await detail()).messages.find(m => m.id === id)?.pendingAction?.status).toBe('failed')
    }
  })

  it('rejects a decision scoped to another conversation or made by an agent', async () => {
    const task = await t.createTask(slug)
    const id = await propose(task.ref)
    const other = crypto.randomUUID()
    expect((await t.request('POST', `/api/reins/sessions/${other}/actions/${id}`, { decision: 'confirm' })).status).toBe(404)
    await expect(t.reins!.actions.resolve(session.id, id, 'confirm', { kind: 'agent', role: 'pm', runId: job.runId })).rejects.toMatchObject({ status: 403 })
    expect((await detail()).messages.find(m => m.id === id)?.pendingAction?.status).toBe('pending')
  })

  it('recovers interrupted execution without replaying it and leaves other pending cards intact', async () => {
    const target = await t.createTask(slug)
    const id = await propose(target.ref)
    const waitingId = await propose(target.ref)
    const [row] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, id))
    await t.db.update(schema.messages).set({ pendingAction: { ...row!.pendingAction!, status: 'executing' } }).where(eq(schema.messages.id, id))
    await t.reins!.actions.recoverInterrupted()
    expect((await detail()).messages.find(m => m.id === id)?.pendingAction).toMatchObject({ status: 'failed', error: expect.stringContaining('interrupted') })
    expect((await detail()).messages.find(m => m.id === waitingId)?.pendingAction?.status).toBe('pending')
    expect((await t.request('GET', `/api/projects/${slug}/tasks/${target.number}`)).status).toBe(200)
    expect(await (await resolve(id, 'confirm')).json()).toMatchObject({ pendingAction: { status: 'failed' } })
  })

  it.each(['card', 'board'])('deletes a task through the %s after all started subtasks are deleted', async (via) => {
    const parent = await t.createTask(slug)
    const path = `/api/projects/${slug}/tasks`
    const [row] = await t.db.select().from(schema.projects).where(eq(schema.projects.id, project.id))
    const children: Task[] = []
    for (let i = 0; i < 2; i++) {
      const res = await t.request('POST', `${path}/${parent.number}/subtasks`, { title: 'Work', type: 'task' })
      expect(res.status).toBe(201)
      children.push(await res.json() as Task)
    }
    const started = await t.db.update(tasks).set({ status: 'in_progress', integrationProtocol: 1 }).where(eq(tasks.parentId, parent.id)).returning()
    expect(started).toHaveLength(2)
    const branch = await taskBase(t.db, started[0]!, row!, t.github)
    expect(branch).not.toBe(project.defaultBranch)
    const pr = via === 'board' ? await t.github.openPullRequest(project.repository, { head: branch, base: project.defaultBranch, title: parent.title, body: '' }) : null
    if (pr) await t.db.update(tasks).set({ deliveryPrNumber: pr.number, deliveryReviewState: 'open' }).where(eq(tasks.id, parent.id))
    const confirm = async () => (await resolve(await propose(parent.ref), 'confirm')).json()
    expect(await confirm()).toMatchObject({ pendingAction: { status: 'failed', error: expect.stringContaining('has subtasks') } })
    if (pr) expect((await t.github.getPullRequest(project.repository, pr.number)).state).toBe('open')
    for (const child of children) expect((await t.request('DELETE', `${path}/${child.number}`)).status).toBe(204)
    const board = async () => (await (await t.request('GET', `${path}?view=board`)).json() as Task[]).map(task => task.id)
    expect(await board()).toContain(parent.id)
    if (via === 'card') expect(await confirm()).toMatchObject({ pendingAction: { status: 'confirmed' } })
    else expect((await t.request('DELETE', `${path}/${parent.number}`)).status).toBe(204)
    expect(await board()).not.toContain(parent.id)
    expect(await t.github.branchHead(project.repository, branch)).toBeNull()
    if (pr) expect((await t.github.getPullRequest(project.repository, pr.number)).state).toBe('closed')
    expect((await t.db.select().from(tasks).where(eq(tasks.id, parent.id)))[0]).toMatchObject({
      deletedAt: expect.any(Date), deliveryBranch: null, deliveryPrNumber: null, deliveryReviewState: null
    })
  })

  it('delivers confirmation and cancellation results on the next warm and cold PM turn', async () => {
    const nextMessage = 'What happened to those tasks?'
    runner.send({ type: 'run.ended', runId: job.runId, leaseEpoch: job.leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
    await vi.waitFor(async () => expect((await detail()).activeRunId).toBeNull(), { timeout: 5000 })
    expect((await t.request('POST', `/api/reins/sessions/${session.id}/messages`, { text: nextMessage })).status).toBe(201)
    const next = await runner.nextTurn(m => m.planSessionId === session.id)
    expect(next.agentSessionId).toBe('confirmation-session')
    // Every card result so far, whether confirmed, cancelled or failed
    const results = await t.db.select().from(schema.messages).where(and(eq(schema.messages.sessionId, session.id), eq(schema.messages.kind, 'action_result')))
    const statuses = new Set((await detail()).messages.flatMap(m => m.pendingAction ? [m.pendingAction.status] : []))
    expect([...statuses]).toEqual(expect.arrayContaining(['confirmed', 'cancelled', 'failed']))
    expect(results.length).toBeGreaterThanOrEqual(3)
    for (const prompt of [next.prompt, next.fallbackPrompt]) {
      for (const result of results) expect(prompt).toContain(result.text)
    }
  })
})
