import { PM_MESSAGE_BODY_MAX, type Inbox, type PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { databaseFixture } from '@corral/db/testing'
import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { FakeRunner } from './fake-runner.ts'
import { createTestApp, type TestApp } from './test-app.ts'

describe.each(['pglite', 'postgres'] as const)('PM Inbox messages on %s', (driver) => {
  let t: TestApp
  let runner: FakeRunner

  databaseFixture(driver, async () => {
    t = await createTestApp(driver, { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
  })
  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  it('sends directly, counts until human dismissal and keeps the message after conversation deletion', async () => {
    const project = await t.createProject()
    const inbox = async () => (await t.request('GET', '/api/inbox')).json() as Promise<Inbox>
    const session = await (await t.request('POST', '/api/reins/sessions', { text: 'Send me the results', projectId: project.id })).json() as PlanSessionDetail
    const job = await runner.nextTurn(m => m.planSessionId === session.id)
    await t.runStarted(runner, job, 'pm-message')
    const call = (tool: string, input: unknown) => runner.call(job.runId, job.leaseEpoch, tool, input)
    const before = await inbox()
    const title = 'Results'
    const body = '**Ready**'
    expect(await call('send_message', { title, body: 'x'.repeat(PM_MESSAGE_BODY_MAX + 1) })).toMatchObject({ ok: false })
    const sent = await call('send_message', { title, body })
    expect(sent).toMatchObject({ ok: true, result: { id: expect.any(String) } })
    const { id } = (sent as { result: { id: string } }).result
    const item = { id, type: 'pm_message', project: null, subject: title, body, sessionId: session.id, unread: true }
    expect(await inbox()).toMatchObject({ count: before.count + 1, needsYou: expect.arrayContaining([expect.objectContaining(item)]) })
    expect(t.events).toContainEqual({ type: 'pm_message.updated', id })
    expect(await call('list_inbox', {})).toMatchObject({ ok: true, result: expect.arrayContaining([expect.objectContaining(item)]) })
    for (const action of ['retry', 'clarify']) {
      expect(await call('act_on_inbox', { taskRef: id, action, text: 'OK' })).toMatchObject({ ok: false, error: expect.stringMatching(/dismiss.*human/i) })
    }
    const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'pm.tool_called'))
    expect(audit).toContainEqual(expect.objectContaining({ detail: expect.objectContaining({ tool: 'send_message', ok: true, runId: job.runId, sessionId: session.id }) }))

    const post = (action: string) => t.request('POST', `/api/pm-messages/${id}/${action}`)
    expect((await post('read')).status).toBe(204)
    const read = await inbox()
    expect(read.count).toBe(before.count + 1)
    expect(read.needsYou.find(i => i.id === id)).toMatchObject({ ...item, unread: false })
    expect((await post('dismiss')).status).toBe(204)
    const dismissed = await inbox()
    expect(dismissed.count).toBe(before.count)
    expect(dismissed.needsYou.some(i => i.id === id)).toBe(false)
    expect(dismissed.resolved.find(i => i.id === id)).toMatchObject({ ...item, unread: false })

    expect(await call('send_message', { title, body, project: project.slug })).toMatchObject({ ok: true })
    const assigned = (await inbox()).needsYou.find(i => i.type === 'pm_message' && i.project?.id === project.id)
    expect(assigned).toBeDefined()
    await t.db.delete(schema.conversations).where(eq(schema.conversations.id, session.id))
    expect((await inbox()).resolved.find(i => i.id === id)).toMatchObject({ sessionId: null, body })
    await t.db.delete(schema.projects).where(eq(schema.projects.id, project.id))
    const afterDelete = await inbox()
    expect(afterDelete.count).toBe(before.count)
    expect(afterDelete.resolved.find(i => i.id === id)).toMatchObject({ sessionId: null, body })
  })
})
