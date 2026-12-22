import type { DesignSession } from '@corral/contracts'
import { schema } from '@corral/db'
import type { GitHubReader } from '@corral/design-svc'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeRunner, type SessionTurnJob } from './fake-runner.ts'
import { createTestApp, type TestApp } from './test-app.ts'

// One ustar archive of regular files, as `tar -cf` writes a folder
function tar(files: Record<string, string>): string {
  const blocks: Buffer[] = []
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write('0000644\0', 100)
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write('        ', 148)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write(`${header.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]).toString('base64')
}

type Story = { id: string, title: string, label: string }
const manifest = (stories: Story[]) => JSON.stringify({
  version: 1,
  components: [{ id: 'button', title: 'Button', group: 'Forms', source: 'src/Button.vue', notes: '', props: [], stories: stories.map(s => ({ id: s.id, title: s.title, path: `stories/${s.id}.html`, props: { label: s.label } })) }]
})
const bundle = (stories: Story[], body: string) => tar({ 'index.html': body, 'catalog.json': manifest(stories), ...Object.fromEntries(stories.map(s => [`stories/${s.id}.html`, s.label])) })
const PRIMARY = { id: 'primary', title: 'Primary', label: 'Go' }
const DECLARED = 'Docs\n\n```corral-catalog\nstories: src/**/*.stories.ts\ncommand: pnpm catalog\nfolder: dist/catalog\n```\n'
const sha = (n: number) => String(n).repeat(40).slice(0, 40)

function fakeGitHub(): { repos: Map<string, string>, github: GitHubReader } {
  const repos = new Map<string, string>()
  return {
    repos,
    github: {
      canRead: () => true,
      async read(path) {
        const [, repository, rest] = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path)!
        const head = repos.get(repository!)
        if (!head) throw new Error('HTTP 404')
        if (rest!.startsWith('commits/')) return { sha: head, commit: { message: 'Head' } }
        if (rest!.startsWith('commits?')) return [{ sha: head, commit: { committer: { date: '2026-12-01T10:00:00Z' }, author: null } }]
        if (rest!.startsWith('contents/CLAUDE.md')) return { content: Buffer.from(DECLARED).toString('base64'), encoding: 'base64' }
        throw new Error('HTTP 404: Not Found')
      }
    }
  }
}

let app: TestApp
let runner: FakeRunner
let gh: ReturnType<typeof fakeGitHub>

beforeEach(async () => {
  gh = fakeGitHub()
  app = await createTestApp('pglite', { listen: true, designGitHub: gh.github })
  runner = await FakeRunner.connect(app.server!.url)
})
afterEach(async () => {
  runner.close()
  await app.close()
})

const design = () => app.design!
const tick = () => void (app.clock.now = new Date(app.clock.now.getTime() + 1000))

// A declared project whose catalog (one Primary story) is built
async function project() {
  const created = await app.createProject()
  gh.repos.set(created.repository!, sha(1))
  tick()
  await design().refresh()
  await expect.poll(() => runner.catalogBuilds.length).toBe(1)
  runner.sendDesign({ type: 'job.result', result: { kind: 'catalog_build', buildId: runner.catalogBuilds[0]!.buildId, build: { status: 'succeeded', bundle: { dataBase64: bundle([PRIMARY], 'catalog') }, log: '' } } })
  await expect.poll(async () => {
    await design().idle()
    return (await app.db.query.designCatalogBuilds.findMany())[0]?.status
  }).toBe('succeeded')
  return created.slug
}

const session = async (id: string) => await (await app.request('GET', `/api/design/sessions/${id}`)).json() as DesignSession

async function start(key: string, text = 'Make the button rounder'): Promise<DesignSession> {
  tick()
  const res = await app.request('POST', '/api/design/sessions', { project: key, componentId: 'button', message: text })
  expect(res.status).toBe(201)
  return await res.json() as DesignSession
}

async function nextTurn(from: FakeRunner, count: number): Promise<SessionTurnJob> {
  await expect.poll(() => from.sessionTurns.length).toBe(count)
  return from.sessionTurns[count - 1]!
}

type Build = { status: 'succeeded', bundle: { dataBase64: string }, log: string } | { status: 'failed', error: string, log: string } | null
function finish(job: SessionTurnJob, build: Build, options: { from?: FakeRunner, epoch?: number, outcome?: 'completed' | 'stuck' } = {}) {
  tick()
  ;(options.from ?? runner).sendDesign({
    type: 'job.result',
    result: {
      kind: 'session_turn', sessionId: job.sessionId, turnId: job.turnId, epoch: options.epoch ?? job.epoch,
      agentSessionId: 'cli-1', exit: { kind: 'exited', code: 0 }, transcript: [],
      outcome: { kind: options.outcome ?? 'completed', summary: 'Rounded the corners' }, commit: sha(9), build, touched: []
    }
  })
}

async function settled(id: string, status: DesignSession['status'] = 'idle') {
  await expect.poll(async () => {
    await design().idle()
    return (await session(id)).status
  }).toBe(status)
  return session(id)
}

describe('Design sessions (D41)', () => {
  it('leases the session branch, places the turn on a runner taking design, and refuses a second message while it runs or rebuilds', async () => {
    const pmOnly = await FakeRunner.connect(app.server!.url, [], 'pm-only', { roles: ['pm'] })
    const key = await project()
    const started = await start(key)
    const job = await nextTurn(runner, 1)
    expect(job).toMatchObject({ kind: 'session_turn', sessionId: started.id, branch: `design/session-${started.id}`, epoch: 1, commit: sha(1), prompt: 'Make the button rounder' })
    expect(pmOnly.sessionTurns).toEqual([])
    const [lease] = await app.db.select().from(schema.designSessionLeases).where(eq(schema.designSessionLeases.sessionId, started.id))
    expect(lease).toMatchObject({ epoch: 1, turnId: job.turnId, runner: 'r1' })
    expect((await session(started.id)).status).toBe('running')

    const refused = await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'And blue' })
    expect(refused.status).toBe(409)
    runner.sendDesign({ type: 'turn.rebuilding', sessionId: job.sessionId, turnId: job.turnId, epoch: job.epoch })
    await settled(started.id, 'rebuilding')
    expect((await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'And blue' })).status).toBe(409)

    finish(job, { status: 'succeeded', bundle: { dataBase64: bundle([PRIMARY], 'v1') }, log: 'built' })
    const idle = await settled(started.id)
    expect(idle.turns.map(t => t.status)).toEqual(['built'])
    expect(idle.messages.map(m => m.role)).toEqual(['human', 'designer'])
    const [released] = await app.db.select().from(schema.designSessionLeases).where(eq(schema.designSessionLeases.sessionId, started.id))
    expect(released).toMatchObject({ epoch: 1, turnId: null, runner: null })

    expect((await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'And blue' })).status).toBe(201)
    const second = await nextTurn(runner, 2)
    expect(second).toMatchObject({ epoch: 2, resumeSessionId: 'cli-1', prompt: 'And blue' })
    pmOnly.close()
  })

  it('queues turns oldest first while the designer\'s concurrency is used up', async () => {
    const key = await project()
    const [designer] = await app.db.select().from(schema.agents).where(eq(schema.agents.role, 'designer'))
    await app.db.update(schema.agents).set({ concurrency: 1 }).where(eq(schema.agents.id, designer!.id))
    const first = await start(key, 'First')
    const second = await start(key, 'Second')
    const third = await start(key, 'Third')
    const job = await nextTurn(runner, 1)
    expect(job.sessionId).toBe(first.id)
    await design().idle()
    expect(runner.sessionTurns).toHaveLength(1)
    expect((await session(second.id)).status).toBe('queued')
    expect((await session(third.id)).status).toBe('queued')

    finish(job, null)
    await settled(first.id)
    expect((await nextTurn(runner, 2)).sessionId).toBe(second.id)
    await design().idle()
    expect((await session(third.id)).status).toBe('queued')
  })

  it('counts Factory\'s active design runs against the designer\'s concurrency', async () => {
    const key = await project()
    const [designer] = await app.db.select().from(schema.agents).where(eq(schema.agents.role, 'designer'))
    await app.db.update(schema.agents).set({ concurrency: 1 }).where(eq(schema.agents.id, designer!.id))
    // A design task's run holds the designer's one unit in Factory
    const [factoryProject] = await app.db.select().from(schema.projects).where(eq(schema.projects.slug, key))
    const task = await app.createTask(key, { title: 'Design the basket', type: 'design' })
    const [run] = await app.db.insert(schema.runs).values({ agentId: designer!.id, role: 'designer', state: 'running', projectId: factoryProject!.id, taskId: task.id }).returning()
    const started = await start(key)
    await design().idle()
    expect(runner.sessionTurns).toEqual([])
    const waiting = await (await app.request('GET', `/api/design/sessions/${started.id}`)).json() as DesignSession
    expect(waiting.status).toBe('queued')

    // The Factory run ends: the next pass places the turn
    await app.db.update(schema.runs).set({ state: 'completed', endedAt: app.clock.now }).where(eq(schema.runs.id, run!.id))
    await design().sweep()
    const job = await nextTurn(runner, 1)
    expect(job.sessionId).toBe(started.id)
    expect((await session(started.id)).status).toBe('running')
  })

  it('queues a turn while no runner taking design has a free slot', async () => {
    runner.close()
    runner = await FakeRunner.connect(app.server!.url, [], 'r1', { slots: 1 })
    const key = await project()
    const [designer] = await app.db.select().from(schema.agents).where(eq(schema.agents.role, 'designer'))
    await app.db.update(schema.agents).set({ concurrency: 5 }).where(eq(schema.agents.id, designer!.id))
    const first = await start(key, 'First')
    const second = await start(key, 'Second')
    const job = await nextTurn(runner, 1)
    await design().idle()
    expect(runner.sessionTurns).toHaveLength(1)
    expect((await session(second.id)).status).toBe('queued')
    finish(job, null)
    await settled(first.id)
    expect((await nextTurn(runner, 2)).sessionId).toBe(second.id)
  })

  it('keeps a turn put back after its runner went away ahead of turns asked for later', async () => {
    const key = await project()
    const [designer] = await app.db.select().from(schema.agents).where(eq(schema.agents.role, 'designer'))
    await app.db.update(schema.agents).set({ concurrency: 1 }).where(eq(schema.agents.id, designer!.id))
    runner.close()
    await design().idle()
    const older = await start(key, 'Older')
    const newer = await start(key, 'Newer')
    // A runner arrives after both were asked for and takes the older; then it goes away
    let r2 = await FakeRunner.connect(app.server!.url, [], 'r2')
    expect((await nextTurn(r2, 1)).sessionId).toBe(older.id)
    r2.close()
    await expect.poll(async () => (await session(older.id)).status).toBe('queued')
    tick()
    r2 = await FakeRunner.connect(app.server!.url, [], 'r3')
    const again = await nextTurn(r2, 1)
    expect(again.sessionId).toBe(older.id)
    expect(again.epoch).toBeGreaterThan(1)
    await design().idle()
    expect((await session(newer.id)).status).toBe('queued')
    r2.close()
  })

  it('places a session\'s next turn on the runner reporting its worktree, without taking the report for a lease message', async () => {
    const key = await project()
    const started = await start(key)
    const first = await nextTurn(runner, 1)
    finish(first, { status: 'succeeded', bundle: { dataBase64: bundle([PRIMARY], 'v1') }, log: '' })
    await settled(started.id)

    const holder = await FakeRunner.connect(app.server!.url, [], 'r2')
    holder.sendDesign({ type: 'session.worktrees', sessionIds: [started.id] })
    // A later message on the same connection is answered only after the report was handled
    holder.sendDesign({ type: 'push.request', sessionId: started.id, turnId: first.turnId, epoch: first.epoch, commit: sha(9) })
    await expect.poll(() => holder.designReceived.find(m => m.type === 'push.permission')).toMatchObject({ allowed: false })
    const [lease] = await app.db.select().from(schema.designSessionLeases).where(eq(schema.designSessionLeases.sessionId, started.id))
    expect(lease).toMatchObject({ epoch: 1, turnId: null, runner: null })

    expect((await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'And blue' })).status).toBe(201)
    expect(await nextTurn(holder, 1)).toMatchObject({ sessionId: started.id, epoch: 2 })
    expect(runner.sessionTurns).toHaveLength(1)
    holder.close()
  })

  it('refuses a transcript, bundle or outcome sent with a stale epoch, and cold-starts a lost turn on another runner', async () => {
    const key = await project()
    const started = await start(key)
    const stale = await nextTurn(runner, 1)
    const other = await FakeRunner.connect(app.server!.url, [], 'r2')
    runner.close()
    const fresh = await nextTurn(other, 1)
    expect(fresh).toMatchObject({ turnId: stale.turnId, epoch: 2, branch: stale.branch })

    // The first runner comes back and answers with its old epoch
    runner = await FakeRunner.connect(app.server!.url)
    runner.sendDesign({ type: 'turn.events', sessionId: stale.sessionId, turnId: stale.turnId, epoch: 1, events: [{ type: 'message', text: 'stale' }] })
    runner.sendDesign({ type: 'push.request', sessionId: stale.sessionId, turnId: stale.turnId, epoch: 1, commit: sha(9) })
    finish(stale, { status: 'succeeded', bundle: { dataBase64: bundle([PRIMARY], 'stale') }, log: '' }, { epoch: 1 })
    await expect.poll(() => runner.designReceived.find(m => m.type === 'push.permission')).toMatchObject({ allowed: false })
    await design().idle()
    const still = await session(started.id)
    expect(still.status).toBe('running')
    expect(still.turns[0]!.steps).toBe(0)
    expect(still.preview).toBeNull()

    finish(fresh, { status: 'succeeded', bundle: { dataBase64: bundle([PRIMARY], 'fresh') }, log: '' }, { from: other })
    await settled(started.id)
    expect(await (await app.request('GET', `/api/design/sessions/${started.id}/preview/`)).text()).toBe('fresh')
    other.close()
  })

  it('serves the last good bundle sandboxed, keeps it through a failed rebuild, and lists the stories the session touched', async () => {
    const key = await project()
    const started = await start(key)
    const shiny = { id: 'shiny', title: 'Shiny', label: 'Shine' }
    finish(await nextTurn(runner, 1), { status: 'succeeded', bundle: { dataBase64: bundle([{ ...PRIMARY, label: 'Go!' }, shiny], 'turn 1') }, log: 'built' })
    let view = await settled(started.id)
    expect(view.preview).toMatchObject({ turn: 1, commit: sha(9) })
    expect(view.stories.map(s => [s.componentId, s.storyId, s.change]).sort()).toEqual([['button', 'primary', 'changed'], ['button', 'shiny', 'added']])

    const res = await app.request('GET', `/api/design/sessions/${started.id}/preview/`)
    expect(await res.text()).toBe('turn 1')
    const csp = res.headers.get('content-security-policy')!
    expect(csp.split('; ')).toEqual(expect.arrayContaining(['sandbox allow-scripts', 'connect-src \'none\'']))
    expect(csp).not.toContain('allow-same-origin')
    expect(await (await app.request('GET', `/api/design/sessions/${started.id}/preview/stories/shiny.html`)).text()).toBe('Shine')

    await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'Break it' })
    finish(await nextTurn(runner, 2), { status: 'failed', error: 'pnpm catalog exited with 1', log: 'boom' })
    view = await settled(started.id)
    expect(view.turns[1]).toMatchObject({ status: 'build_failed', build: { status: 'failed', error: 'pnpm catalog exited with 1', log: 'boom' } })
    expect(view.preview).toMatchObject({ turn: 1 })
    const kept = await app.request('GET', `/api/design/sessions/${started.id}/preview/`)
    expect(await kept.text()).toBe('turn 1')
    expect(kept.headers.get('content-security-policy')).toContain('sandbox allow-scripts')
    expect((await app.request('GET', `/api/design/sessions/${started.id}/preview/missing.html`)).status).toBe(404)
  })

  it('stops a running turn and frees the composer; the stopped runner is not heard after', async () => {
    const key = await project()
    const started = await start(key)
    const job = await nextTurn(runner, 1)
    const stopped = await app.request('POST', `/api/design/sessions/${started.id}/stop`)
    expect(stopped.status).toBe(200)
    expect(await stopped.json()).toMatchObject({ status: 'idle', turns: [{ status: 'failed' }] })
    await expect.poll(() => runner.designReceived.find(m => m.type === 'turn.stop')).toMatchObject({ turnId: job.turnId, epoch: job.epoch })

    finish(job, { status: 'succeeded', bundle: { dataBase64: bundle([PRIMARY], 'late') }, log: '' })
    await design().idle()
    expect((await session(started.id)).preview).toBeNull()
    expect((await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'Again' })).status).toBe(201)
    expect((await nextTurn(runner, 2)).epoch).toBe(2)
  })

  it('records a designer that is stuck on a project with no declaration as an error in the session', async () => {
    const key = await project()
    const started = await start(key)
    finish(await nextTurn(runner, 1), null, { outcome: 'stuck' })
    const view = await settled(started.id)
    expect(view.messages.at(-1)).toMatchObject({ role: 'designer', kind: 'error' })
    expect(view.turns[0]!.status).toBe('failed')
  })

  it('lists sessions, and a component\'s sessions', async () => {
    const key = await project()
    const started = await start(key)
    const list = await (await app.request('GET', '/api/design/sessions')).json() as { id: string }[]
    expect(list.map(s => s.id)).toEqual([started.id])
    const component = await (await app.request('GET', `/api/design/projects/${key}/components/button`)).json() as { sessions: { id: string }[] }
    expect(component.sessions.map(s => s.id)).toEqual([started.id])
  })
})

describe('Send to Factory (D41)', () => {
  const ROUND = { id: 'primary', title: 'Primary', label: 'Round' }
  const GHOST = { id: 'ghost', title: 'Ghost', label: 'Ghost' }
  const png = (n: number) => Buffer.from(`png-${n}`).toString('base64')

  // A session whose one turn built Primary changed and Ghost added
  async function built() {
    const key = await project()
    const started = await start(key)
    finish(await nextTurn(runner, 1), { status: 'succeeded', bundle: { dataBase64: bundle([ROUND, GHOST], 'v1') }, log: '' })
    await settled(started.id)
    return started.id
  }

  // Sends and answers the screenshot job the send places
  async function send(id: string, note: string, capture: 'ok' | 'fail' = 'ok') {
    const count = runner.versionFreezes.length
    const response = app.request('POST', `/api/design/sessions/${id}/versions`, { note })
    await expect.poll(() => runner.versionFreezes.length).toBe(count + 1)
    const job = runner.versionFreezes[count]!
    runner.sendDesign({
      type: 'job.result',
      result: {
        kind: 'version_freeze', freezeId: job.freezeId,
        capture: capture === 'ok' ? { status: 'succeeded', screenshots: job.stories.map((s, i) => ({ componentId: s.componentId, storyId: s.storyId, dataBase64: png(i) })) } : { status: 'failed', error: 'agent-browser crashed' }
      }
    })
    return { job, res: await response }
  }

  const refusal = async (id: string) => {
    const res = await app.request('POST', `/api/design/sessions/${id}/versions`, { note: '' })
    expect(res.status).toBe(409)
    return ((await res.json()) as { error: { code: string } }).error.code
  }

  it('freezes the preview as v1 with its bundle, design.md, a screenshot per covered story and its commit, and opens one Plan session', async () => {
    const id = await built()
    const { job, res } = await send(id, 'Use the new radius everywhere')
    expect(res.status).toBe(201)
    expect(job.stories.map(s => `${s.componentId}/${s.storyId}`).sort()).toEqual(['button/ghost', 'button/primary'])
    const version = await res.json() as DesignSession['versions'][number]
    expect(version).toMatchObject({ number: 1, branch: `design/session-${id}`, commit: sha(9), screenshots: 2 })
    expect(version.covers).toEqual([{ componentId: 'button', title: 'Button', stories: [{ id: 'primary', title: 'Primary' }, { id: 'ghost', title: 'Ghost' }] }])

    const frozen = await design().designLink.getVersion(id, 1)
    expect(frozen.spec).toContain('`button/primary`): changed')
    expect(frozen.spec).toContain('`button/ghost`): added')
    expect(frozen.spec).toContain('Rounded the corners')
    expect(frozen.spec).toContain('"label": "Ghost"')
    expect(frozen.screenshots.map(s => s.dataBase64).sort()).toEqual([png(0), png(1)])
    expect(frozen.bundle.dataBase64).toBe(bundle([ROUND, GHOST], 'v1'))

    const conversations = await app.db.select().from(schema.conversations)
    expect(conversations.map(c => c.id)).toEqual([version.planSessionId])
    const [first] = await app.db.select().from(schema.messages).where(eq(schema.messages.sessionId, version.planSessionId))
    expect(first).toMatchObject({ role: 'human' })
    expect(first!.text).toContain(`/design/sessions/${id}`)
    expect(first!.text).toContain('v1')
    expect(first!.text).toContain('Use the new radius everywhere')
    expect((await session(id)).versions.map(v => v.planSessionId)).toEqual([version.planSessionId])
  })

  it('keeps v1 as sent through later turns and numbers the next send v2', async () => {
    const id = await built()
    const v1 = await (await send(id, '')).res.json() as DesignSession['versions'][number]
    const before = await design().designLink.getVersion(id, 1)

    expect((await app.request('POST', `/api/design/sessions/${id}/messages`, { text: 'Drop the ghost' })).status).toBe(201)
    const second = await nextTurn(runner, 2)
    finish(second, { status: 'succeeded', bundle: { dataBase64: bundle([ROUND], 'v2') }, log: '' })
    await settled(id)

    expect(await design().designLink.getVersion(id, 1)).toEqual(before)
    const { job, res } = await send(id, '')
    expect(res.status).toBe(201)
    expect(job.stories.map(s => s.storyId)).toEqual(['primary'])
    const v2 = await res.json() as DesignSession['versions'][number]
    expect(v2.number).toBe(2)
    expect(v2.planSessionId).not.toBe(v1.planSessionId)
    expect((await design().designLink.listVersions(id)).map(v => v.number)).toEqual([1, 2])
    expect((await design().designLink.getVersion(id)).version.id).toBe(v2.id)
  })

  it('refuses to send while a turn runs or the preview rebuilds, with no preview, or after a failed build', async () => {
    const key = await project()
    const started = await start(key)
    const first = await nextTurn(runner, 1)
    expect(await refusal(started.id)).toBe('turn_running')
    runner.sendDesign({ type: 'turn.rebuilding', sessionId: first.sessionId, turnId: first.turnId, epoch: first.epoch })
    await settled(started.id, 'rebuilding')
    expect(await refusal(started.id)).toBe('preview_rebuilding')
    finish(first, null)
    await settled(started.id)
    expect(await refusal(started.id)).toBe('no_preview')

    await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'Try again' })
    finish(await nextTurn(runner, 2), { status: 'succeeded', bundle: { dataBase64: bundle([ROUND], 'ok') }, log: '' })
    await settled(started.id)
    await app.request('POST', `/api/design/sessions/${started.id}/messages`, { text: 'Break it' })
    finish(await nextTurn(runner, 3), { status: 'failed', error: 'tsc failed', log: '' })
    await settled(started.id)
    expect(await refusal(started.id)).toBe('build_failed')
    expect(runner.versionFreezes).toEqual([])
    expect(await app.db.select().from(schema.designSessionVersions)).toEqual([])
  })

  it('leaves no version and opens no Plan session when the screenshots fail', async () => {
    const id = await built()
    const { res } = await send(id, '', 'fail')
    expect(res.status).toBe(409)
    expect(await app.db.select().from(schema.designSessionVersions)).toEqual([])
    expect(await app.db.select().from(schema.conversations)).toEqual([])
    // Nothing is left half-sent: the next send is v1
    const retry = await send(id, '')
    expect(((await retry.res.json()) as { number: number }).number).toBe(1)
  })

  it('returns the build tasks Factory pinned to each version, with their statuses, on the session read', async () => {
    const id = await built()
    const v1 = await (await send(id, '')).res.json() as DesignSession['versions'][number]
    await design().designLink.buildTasks(v1.id, [{ ref: 'TA-7', title: 'Build the button', status: 'in_progress' }])
    await design().designLink.buildTasks(v1.id, [{ ref: 'TA-7', title: 'Build the button', status: 'done' }, { ref: 'TA-8', title: 'Ghost', status: 'ready' }])
    const read = await session(id)
    expect(read.versions[0]).toMatchObject({ planSessionId: v1.planSessionId, tasks: [{ ref: 'TA-7', title: 'Build the button', status: 'done' }, { ref: 'TA-8', title: 'Ghost', status: 'ready' }] })
    expect(read.latestVersion).toMatchObject({ number: 1, planSessionId: v1.planSessionId })
  })
})
