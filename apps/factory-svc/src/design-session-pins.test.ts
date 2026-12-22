import type { DesignVersion, PlanSessionDetail, Task } from '@corral/contracts'
import { DesignLinkError } from '@corral/contracts/app-links'
import { schema } from '@corral/db'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { factoryDesigners } from './design-link.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner, type TurnJob } from './fake-runner.ts'

// Build tasks pinned to a Design session's component version (D41): read
// through DesignLink, checked against what the version covers, flagged
// when a newer version is sent, and reported back to Design
describe('session version pins', () => {
  let t: TestApp
  let runner: FakeRunner
  let job: TurnJob
  let session: PlanSessionDetail
  const sessionId = '6a1c1d6e-2b9f-4f0e-8d2a-7c4b1e9f0a11'
  const v1: DesignVersion = {
    id: '9b8a7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c01', sessionId, sessionTitle: 'Header refresh', number: 1, note: '', branch: 'design/session-header', commit: 'c0ffee1', sentAt: new Date(0).toISOString(),
    covers: [
      { componentId: 'button', title: 'Button', stories: [{ id: 'primary', title: 'Primary' }, { id: 'disabled', title: 'Disabled' }] },
      { componentId: 'header', title: 'Header', stories: [{ id: 'default', title: 'Default' }] }
    ],
    screenshots: 3, planSessionId: 'plan-1', tasks: []
  }
  const v2: DesignVersion = { ...v1, id: '9b8a7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c02', number: 2, commit: 'c0ffee2' }
  const read = {
    version: v1,
    spec: '# Design v1: Header refresh\n\n## Button (`button`): changed\n',
    bundle: { dataBase64: Buffer.from('bundle-bytes').toString('base64') },
    screenshots: [
      { componentId: 'button', storyId: 'primary', fileName: 'button--primary.png', contentType: 'image/png', dataBase64: Buffer.from('png-1').toString('base64') },
      { componentId: 'button', storyId: 'disabled', fileName: 'button--disabled.png', contentType: 'image/png', dataBase64: Buffer.from('png-2').toString('base64') },
      { componentId: 'header', storyId: 'default', fileName: 'header--default.png', contentType: 'image/png', dataBase64: Buffer.from('png-3').toString('base64') }
    ]
  }
  const plan = (design: unknown) => ({
    title: 'Header', summary: 'Build the header',
    tasks: [{ key: 't1', title: 'Primary button', description: 'Build it', type: 'task', acceptanceCriteria: ['It works'], dependsOn: [], design }]
  })

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    runner = await FakeRunner.connect(t.server!.url)
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    session = await (await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Build the header' })).json() as PlanSessionDetail
    job = await runner.nextTurn(m => m.planSessionId === session.id)
    runner.send({ type: 'run.started', runId: job.runId, leaseEpoch: job.leaseEpoch, agentSessionId: 'session-pins' })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  const link = () => t.orchestrator.design()!
  const call = (tool: string, input: unknown) => runner.call(job.runId, job.leaseEpoch, tool, input) as Promise<{ ok: boolean, result?: unknown, error?: string }>
  const getTask = (ref: string) => t.request('GET', `/api/tasks/${ref}`).then(r => r.json()) as Promise<Task>
  const draftRef = async () => {
    const detail = await (await t.request('GET', `/api/reins/sessions/${session.id}`)).json() as PlanSessionDetail
    return detail.plans.at(-1)!.tasks[0]!.ref!
  }
  const fakeDesign = (versions: DesignVersion[]) => {
    vi.spyOn(link(), 'listVersions').mockResolvedValue(versions)
    const getVersion = vi.spyOn(link(), 'getVersion').mockImplementation(async (_id, number) => {
      if (number !== undefined && number !== 1) throw new DesignLinkError(404, 'not_found', 'No such version')
      return read
    })
    const buildTasks = vi.spyOn(link(), 'buildTasks').mockResolvedValue()
    return { getVersion, buildTasks }
  }

  it('get_design reads a session version through the link, and a pinned task gets only its pinned stories', async () => {
    const { getVersion } = fakeDesign([v1])
    const bySession = await call('get_design', { sessionId, version: 1 })
    expect(bySession).toMatchObject({
      ok: true,
      result: {
        taskRef: null, session: { id: sessionId, title: 'Header refresh' }, version: 1, branch: 'design/session-header', commitSha: 'c0ffee1',
        spec: expect.stringContaining('`button`'), bundle: read.bundle,
        pinnedStories: [{ componentId: 'button', storyIds: ['primary', 'disabled'] }, { componentId: 'header', storyIds: ['default'] }]
      }
    })
    expect((bySession.result as { screenshots: unknown[] }).screenshots).toHaveLength(3)
    expect(getVersion).toHaveBeenCalledWith(sessionId, 1)

    const unknown = await call('get_design', { sessionId, version: 7 })
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain('v7')

    expect(await call('propose_plan', plan({ sessionId, version: 1, components: [{ componentId: 'button', storyIds: ['primary'] }] }))).toMatchObject({ ok: true })
    const pinned = await call('get_design', { taskRef: await draftRef() })
    expect(pinned).toMatchObject({ ok: true, result: { session: { id: sessionId }, version: 1, commitSha: 'c0ffee1', pinnedStories: [{ componentId: 'button', storyIds: ['primary'] }] } })
  })

  it('refuses a pin naming a story the version does not cover', async () => {
    fakeDesign([v1])
    const refused = await call('propose_plan', plan({ sessionId, version: 1, components: [{ componentId: 'button', storyIds: ['ghost'] }] }))
    expect(refused.ok).toBe(false)
    expect(JSON.stringify(refused)).toContain('button/ghost')
  })

  it('reports the pinned tasks to Design, and flags the pin when a newer version is sent before the task starts', async () => {
    // A session no earlier test pinned
    const other = '6a1c1d6e-2b9f-4f0e-8d2a-7c4b1e9f0a22'
    const first = { ...v1, id: '9b8a7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c11', sessionId: other }
    const { buildTasks } = fakeDesign([first])
    expect(await call('propose_plan', plan({ sessionId: other, version: 1, components: [{ componentId: 'button', storyIds: ['primary', 'disabled'] }] }))).toMatchObject({ ok: true })
    const ref = await draftRef()
    await vi.waitFor(() => expect(buildTasks).toHaveBeenCalledWith(first.id, [expect.objectContaining({ ref, status: 'draft' })]))

    const task = await getTask(ref)
    expect(task.design).toMatchObject({ taskRef: null, sessionId: other, sessionTitle: 'Header refresh', version: 1, newerVersion: null, components: [{ componentId: 'button', title: 'Button', storyIds: ['primary', 'disabled'] }] })

    // Design sends v2 from the same session
    await factoryDesigners(t.db, undefined, t.deps.events).versionSent!({ ...v2, sessionId: other })
    expect((await getTask(ref)).design?.newerVersion).toBe(2)

    // Once the task has had a run, the pin stays as built
    const [agent] = await t.db.select().from(schema.agents).limit(1)
    await t.db.insert(schema.runs).values({ agentId: agent!.id, projectId: task.projectId, taskId: task.id, role: 'developer', state: 'running', startedAt: new Date() })
    expect((await getTask(ref)).design?.newerVersion).toBeNull()
  })
})
