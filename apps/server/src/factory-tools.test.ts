import { AppToolbox, catalogueHash, type AppToolContext } from '@corral/app-tools'
import type { Inbox, PlanSessionDetail, Project } from '@corral/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FakeRunner } from './fake-runner.ts'
import { createTestApp, TEST_APP_TOKEN, type TestApp } from './test-app.ts'

// Factory's PM tools as app tools (D36): another app's agent calls them over
// HTTP with the shared app token, in its own conversation
describe('Factory\'s agent tools', () => {
  let t: TestApp
  let box: AppToolbox
  let project: Project
  let other: Project
  let session: PlanSessionDetail
  let agent: AppToolContext
  let runner: FakeRunner

  const human = () => ({ ...agent, actor: t.actor })

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    // A Plan session needs a runner for its first turn
    runner = await FakeRunner.connect(t.server!.url)
    box = new AppToolbox([{ kind: 'remote', app: 'factory', url: t.server!.url, token: TEST_APP_TOKEN }])
    project = await t.createProject()
    other = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    await t.request('PATCH', `/api/projects/${other.slug}`, { paused: true })
    session = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Plan the login work' })).json() as PlanSessionDetail
    // Juno's turn in it: a plan is only saved while the turn proposing it is live
    const turn = await runner.turn(session.id)
    agent = {
      caller: { kind: 'run', app: 'reins', runId: turn.runId, role: 'pm' },
      toolsets: ['factory.read', 'factory.act'],
      conversationId: session.id,
      projectId: project.id,
      actor: { kind: 'agent', role: 'pm', runId: turn.runId, sessionId: session.id }
    }
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  it('lists every PM tool but the conversation\'s own, with its input and confirm policy', async () => {
    const specs = new Map((await box.specs()).map(spec => [spec.name, spec]))
    expect(specs.get('list_tasks')).toMatchObject({ app: 'factory', confirm: 'never', toolset: 'factory.read', inputSchema: { properties: expect.objectContaining({ project: expect.anything(), status: expect.anything() }) } })
    expect(specs.get('delete_task')).toMatchObject({ confirm: 'always', toolset: 'factory.act' })
    expect(specs.get('update_project')).toMatchObject({ confirm: 'maybe' })
    expect(specs.get('act_on_inbox')).toMatchObject({ confirm: 'maybe' })
    expect(specs.get('propose_plan')).toMatchObject({ confirm: 'never' })
    for (const tool of ['ask_question', 'list_threads', 'read_thread', 'close_thread', 'start_thread', 'message_thread', 'attach_evidence']) expect(specs.has(tool)).toBe(false)
  })

  it('only acts for a caller given the act toolset', async () => {
    const reader = { ...agent, toolsets: ['factory.read'] }
    expect(await box.call('list_projects', {}, reader)).toMatchObject({ ok: true })
    expect(await box.call('create_task', { title: 'Sneaky' }, reader)).toMatchObject({ ok: false, error: expect.stringContaining('factory.act') })
  })

  it('lets an agent outside Corral read, under its token\'s name, and never act (D37)', async () => {
    const outside: AppToolContext = {
      caller: { kind: 'external', tokenId: 'k1', tokenName: 'Laptop Claude', client: 'claude-code', sessionId: 's1' },
      toolsets: ['factory.read', 'factory.act'],
      conversationId: null,
      projectId: null,
      actor: { kind: 'external', tokenId: 'k1', tokenName: 'Laptop Claude' }
    }
    expect(await box.call('list_tasks', { project: project.slug }, outside)).toMatchObject({ ok: true })
    // Reads that Factory audits show in Activity as the token
    expect(await box.call('list_projects', {}, outside)).toMatchObject({ ok: true })
    const inbox = await (await t.request('GET', '/api/inbox')).json() as Inbox
    expect(inbox.activity.find(item => item.sender.name === 'Laptop Claude')).toBeTruthy()
    expect(await box.call('create_task', { project: project.slug, title: 'From outside', type: 'task' }, outside)).toMatchObject({ ok: false, error: expect.stringContaining('only read') })
  })

  it('acts straight away on a direct tool, audited for Activity', async () => {
    const listed = await box.call('list_projects', {}, agent)
    expect(listed).toMatchObject({ ok: true, result: { projects: expect.arrayContaining([expect.objectContaining({ slug: project.slug })]) } })
    const inbox = await (await t.request('GET', '/api/inbox')).json() as Inbox
    expect(inbox.activity.map(item => item.subject)).toContain('Listed 2 projects')
  })

  it('resolves a scoped tool\'s project from its input or the conversation', async () => {
    await t.createTask(project.slug, { title: 'Ours' })
    await t.createTask(other.slug, { title: 'Theirs' })
    const titles = (outcome: unknown) => (outcome as { result: { tasks: { title: string }[] } }).result.tasks.map(task => task.title)
    expect(titles(await box.call('list_tasks', {}, agent))).toEqual(['Ours'])
    expect(titles(await box.call('list_tasks', { project: other.slug }, { ...agent, projectId: null }))).toEqual(['Theirs'])
    expect(await box.call('list_tasks', {}, { ...agent, projectId: null })).toMatchObject({ ok: false, error: expect.stringContaining('Provide a project slug') })
  })

  it('asks for a card before a confirm-required tool acts, bound to what it proposes', async () => {
    const task = await t.createTask(project.slug, { title: 'Old idea' })
    const card = await box.call('delete_task', { taskRef: task.ref }, agent)
    expect(card).toMatchObject({ ok: 'confirm', summary: expect.stringContaining(`Delete ${task.ref}: Old idea`), prepared: expect.anything() })
    if (card.ok !== 'confirm') throw new Error('No card')
    const exists = async () => (await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}`)).status === 200
    expect(await exists()).toBe(true)

    // The task changed after the card was shown: Confirm refuses
    await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { title: 'Renamed idea' })
    expect(await box.call('delete_task', { taskRef: task.ref }, human(), true, card.prepared)).toEqual({ ok: false, error: 'The target of this action has changed' })
    expect(await box.call('delete_task', { taskRef: task.ref }, human(), true)).toMatchObject({ ok: false })
    expect(await exists()).toBe(true)

    const fresh = await box.call('delete_task', { taskRef: task.ref }, agent)
    if (fresh.ok !== 'confirm') throw new Error('No card')
    expect(await box.call('delete_task', { taskRef: task.ref }, human(), true, fresh.prepared)).toMatchObject({ ok: true })
    expect(await exists()).toBe(false)
    const inbox = await (await t.request('GET', '/api/inbox')).json() as Inbox
    expect(inbox.activity.map(item => item.subject)).toContain(fresh.summary)
  })

  it('acts on a gated tool directly, and takes a card when the call lowers a gate', async () => {
    const read = async () => (await (await t.request('GET', `/api/projects/${other.slug}`)).json()) as Project
    const cap = (await read()).failedRunCap
    expect(await box.call('update_project', { project: other.slug, failedRunCap: cap - 1 }, agent)).toMatchObject({ ok: true })
    expect((await read()).failedRunCap).toBe(cap - 1)

    const raise = { project: other.slug, failedRunCap: cap + 2 }
    const card = await box.call('update_project', raise, agent)
    expect(card).toMatchObject({ ok: 'confirm', summary: expect.stringContaining(`raise the failed run cap from ${cap - 1} to ${cap + 2}`) })
    expect((await read()).failedRunCap).toBe(cap - 1)
    if (card.ok !== 'confirm') throw new Error('No card')
    expect(await box.call('update_project', raise, human(), true, card.prepared)).toMatchObject({ ok: true })
    expect((await read()).failedRunCap).toBe(cap + 2)
    // Once applied it lowers nothing, so the same card no longer confirms
    expect(await box.call('update_project', raise, human(), true, card.prepared)).toMatchObject({ ok: false, error: 'The target of this action has changed' })
  })

  it('proposes a plan in the conversation, returning what a card shows', async () => {
    const proposed = await box.call('propose_plan', {
      title: 'Login', summary: 'Email login first',
      tasks: [{ key: 'login', title: 'Add login', type: 'task', description: 'Email and password', acceptanceCriteria: ['Signs in'] }]
    }, agent)
    expect(proposed).toMatchObject({ ok: true, result: { planId: expect.any(String), version: 1, title: 'Login', summary: 'Email login first', attachment: { app: 'factory', kind: 'plan', text: 'Email login first' } } })
    const detail = await (await t.request('GET', `/api/reins/sessions/${session.id}`)).json() as PlanSessionDetail
    expect(detail.plans[0]).toMatchObject({ id: (proposed as { result: { planId: string } }).result.planId, status: 'proposed' })
  })

  it('refuses a caller without the app token', async () => {
    const response = await fetch(new URL('/api/agent-tools', t.server!.url), { headers: { authorization: 'Bearer wrong' } })
    expect(response.status).toBe(401)
    const call = await fetch(new URL('/api/agent-tools/call', t.server!.url), { method: 'POST', body: JSON.stringify({ tool: 'list_projects', input: {}, context: agent }) })
    expect(call.status).toBe(401)
  })

  it('refuses a call whose actor Factory doesn\'t know', async () => {
    expect(await box.call('list_projects', {}, { ...agent, actor: { kind: 'robot' } })).toMatchObject({ ok: false, error: expect.stringContaining('actor') })
  })
})

// Stable's registry says where Factory's tools are, for every other app (D37)
describe('Factory in the tool registry', () => {
  it('registers where other apps reach its tools, and a hash of them', async () => {
    const t = await createTestApp('pglite', { factoryUrl: 'http://factory.test:4100' })
    try {
      expect(t.runner.embedded!.hub.tools()).toEqual([{ app: 'factory', url: 'http://factory.test:4100', catalogueHash: catalogueHash('factory', t.orchestrator.appTools) }])
    } finally {
      await t.close()
    }
  })

  it('registers nothing without a URL other apps can reach', async () => {
    const t = await createTestApp('pglite')
    try {
      expect(t.runner.embedded!.hub.tools()).toEqual([])
    } finally {
      await t.close()
    }
  })
})
