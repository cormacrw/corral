import { callTool, type AppToolContext } from '@corral/app-tools'
import { schema, type DatabaseHandle } from '@corral/db'
import { createTestDatabase, requireDatabase } from '@corral/db/testing'
import { StableHub, STABLE_PROTOCOL_VERSION, type RunnerToStable, type StableToRunner } from '@corral/stable'
import type { AgentAppMessage, AgentRunnerMessage } from '@corral/stable-protocol/agent'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { CHAT_MODELS } from '@corral/core'
import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Library } from './library.ts'
import { Pages } from './pages.ts'
import { Sources, type GitHubReader } from './sources.ts'

let database: DatabaseHandle
beforeEach(async () => {
  database = await createTestDatabase('pglite')
})
afterEach(async () => {
  await database.close()
})

const REPO = 'acme/widgets'

// GitHub as a runner would read it: a repository, its pull requests and its
// default branch, which a test can move
function fakeGitHub() {
  const state: { head: string, pulls: { number: number, title: string, body: string, state: string, html_url: string, user: { login: string }, head: { ref: string }, base: { ref: string }, created_at: string, updated_at: string, merged_at: string | null, closed_at: string | null }[] } = {
    head: 'aaaaaaa1',
    pulls: [
      { number: 7, title: 'Add the runner network', body: 'Runners dial Stable.', state: 'closed', html_url: 'https://github.com/acme/widgets/pull/7', user: { login: 'pat' }, head: { ref: 'stable' }, base: { ref: 'main' }, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z', merged_at: '2026-11-02T00:00:00Z', closed_at: '2026-11-02T00:00:00Z' },
      { number: 8, title: 'Library', body: 'A living documentation store.', state: 'open', html_url: 'https://github.com/acme/widgets/pull/8', user: { login: 'pat' }, head: { ref: 'library' }, base: { ref: 'main' }, created_at: '2026-11-03T00:00:00Z', updated_at: '2026-11-03T00:00:00Z', merged_at: null, closed_at: null }
    ]
  }
  const reads: string[] = []
  const github: GitHubReader = {
    async read(path) {
      reads.push(path)
      if (path === `repos/${REPO}`) return { full_name: REPO, default_branch: 'main' }
      if (path.startsWith(`repos/${REPO}/pulls?`)) return state.pulls
      if (/\/pulls\/\d+\/files/.test(path)) return [{ filename: 'packages/backend/stable/src/hub.ts', status: 'added' }]
      if (path === `repos/${REPO}/commits/main` || path === `repos/${REPO}/commits/develop`) return { sha: state.head, html_url: 'https://github.com/acme/widgets/commit/x', commit: { message: 'Head', author: null } }
      if (path.startsWith(`repos/${REPO}/compare/`)) return { html_url: 'https://github.com/acme/widgets/compare/x', commits: [{ sha: state.head, html_url: '', commit: { message: 'Merge #8', author: { name: 'pat', date: '' } } }], files: [{ filename: 'apps/library-svc/src/index.ts', status: 'added', additions: 10, deletions: 0 }] }
      throw new Error(`Unexpected read ${path}`)
    }
  }
  return { state, github, reads }
}

const outside: AppToolContext = { caller: { kind: 'external', tokenId: 't1', tokenName: 'Laptop', client: 'claude-code', sessionId: 's1' }, toolsets: ['library.read'], projectId: null, conversationId: null, actor: null }

describe('Library pages', () => {
  it('files pages by project, with a few at the top level, and keeps every revision', async () => {
    const pages = new Pages(database.db)
    await database.db.insert(schema.libraryProjects).values([{ key: 'widgets', repository: 'acme/widgets', name: 'widgets' }, { key: 'gadgets', repository: 'acme/gadgets', name: 'gadgets' }])
    const section = { heading: 'Runners', body: 'Runners dial out to Stable over a WebSocket and reconnect with backoff.', status: 'established' as const, sources: [] }
    await pages.write('widgets', { path: 'architecture/runner-network', title: 'The runner network', summary: 'How runners connect.', sections: [section], reason: 'First write' }, null)
    await pages.write('widgets', { path: 'architecture/runner-network', title: 'The runner network', summary: 'How runners connect and update.', sections: [section, { ...section, heading: 'Updates', body: 'Draining, then a rebuild.', status: 'in_progress' }], reason: 'Updates' }, null)
    // The same path in another project is another page
    await pages.write('gadgets', { path: 'architecture/runner-network', title: 'Gadget runners', summary: 'Gadgets have no runners.', sections: [{ ...section, body: 'None here.' }], reason: 'First write' }, null)
    await pages.write(null, { path: 'glossary', title: 'Glossary', summary: 'Terms every project uses.', sections: [{ ...section, heading: 'Runner', body: 'A machine that runs agents.' }], reason: 'First write' }, null)
    await expect(pages.write('nope', { path: 'x', title: 'x', summary: 'x', sections: [section], reason: 'x' }, null)).rejects.toThrow(/No project/)

    // A project's search covers it and the top level, not other projects
    expect((await pages.search('how do runners reconnect', 10, 'widgets')).map(hit => [hit.project, hit.path])).toEqual([['widgets', 'architecture/runner-network']])
    expect((await pages.search('runner', 10, 'gadgets')).map(hit => hit.project).sort()).toEqual(['gadgets', null])
    const page = await pages.get('widgets', 'architecture/runner-network')
    expect(page).toMatchObject({ project: 'widgets', revision: 2, statuses: { established: 1, in_progress: 1 } })
    expect(page!.revisions.map(r => r.change)).toEqual(['written', 'created'])

    // Pages move between projects and to the top level
    await pages.move({ project: 'gadgets', path: 'architecture/runner-network' }, { project: null, path: 'runners-across-projects' }, 'Spans projects', null)
    await expect(pages.move({ project: null, path: 'glossary' }, { project: 'widgets', path: 'architecture/runner-network' }, 'Clash', null)).rejects.toThrow(/already/)
    await pages.remove(null, 'runners-across-projects', 'Merged elsewhere', null)
    expect((await pages.list()).map(p => [p.project, p.path])).toEqual([[null, 'glossary'], ['widgets', 'architecture/runner-network']])
    expect((await pages.projects()).map(p => [p.key, p.pages])).toEqual([['gadgets', 0], ['widgets', 1]])
  })
})

describe('Library sources', () => {
  it('follows Factory branch changes, preserves removals and restores through GitHub', async () => {
    const { db } = database
    const { github, reads } = fakeGitHub()
    const library = new Library({ db, syncMinutes: 0 })
    const { sources } = library
    await db.insert(schema.projects).values({ name: 'Widgets', slug: 'widgets', prefix: 'WID', repository: REPO, defaultBranch: 'main' })
    await library.init()
    await sources.syncAll(github)
    await sources.mark((await sources.pending(10)).map(item => item.id), 'absorbed', null)
    await db.update(schema.projects).set({ defaultBranch: 'develop' })
    await library.sync()
    await sources.syncAll(github)
    expect(await sources.pending(10)).toMatchObject([{ kind: 'code_snapshot', branch: 'develop' }])

    const code = (await sources.list()).find(source => source.kind === 'code')!
    await sources.remove(code.id)
    await library.sync()
    expect(await sources.list()).toMatchObject([{ kind: 'github_prs' }])
    await sources.remove((await sources.list())[0]!.id)
    await library.init()
    expect(await sources.list()).toEqual([])
    await sources.add(REPO, github)
    expect(reads).toContain(`repos/${REPO}`)
    expect(await sources.list()).toMatchObject([{ branch: 'develop' }, { branch: 'develop' }])
    await db.update(schema.projects).set({ defaultBranch: 'main' })
    await library.sync()
    expect((await sources.list()).map(source => source.branch)).toEqual(['main', 'main'])
    await db.update(schema.projects).set({ repository: 'acme/gadgets' })
    await library.sync()
    expect(await sources.list()).toHaveLength(4)
  })

  it('discovers projects with scheduled reads off and ignores a read from the previous branch', async () => {
    const { db } = database
    const library = new Library({ db, syncMinutes: 0 })
    await library.init()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      library.start()
      await db.insert(schema.projects).values({ name: 'Widgets', slug: 'widgets', prefix: 'WID', repository: REPO, defaultBranch: 'main' })
      await vi.advanceTimersByTimeAsync(15_000)
      await vi.waitFor(async () => expect(await library.sources.list()).toHaveLength(2))
    } finally {
      library.stop()
      vi.useRealTimers()
    }
    const { github } = fakeGitHub()
    await library.sources.syncAll({
      async read(path) {
        if (path.includes('/pulls?')) return []
        await db.update(schema.projects).set({ defaultBranch: 'develop' })
        await library.sources.reconcile()
        return github.read(path)
      }
    })
    expect(await library.sources.pendingCount()).toBe(0)
    await library.sources.syncAll(github)
    expect(await library.sources.pending(10)).toContainEqual(expect.objectContaining({ kind: 'code_snapshot', branch: 'develop' }))
  })

  it('shares one Library project across GitHub name variants and keeps unrelated manual sources', async () => {
    const { db } = database
    const library = new Library({ db })
    const manual = await library.sources.add(REPO, fakeGitHub().github)
    await db.insert(schema.projects).values([
      { name: 'First', slug: 'first', prefix: 'ONE', repository: 'Acme/tools', defaultBranch: 'main' },
      { name: 'Second', slug: 'second', prefix: 'TWO', repository: 'acme/tools', defaultBranch: 'main' }
    ])
    await library.init()
    await library.sync()
    await library.sync()
    expect(await library.pages.projects()).toHaveLength(2)
    expect(await library.sources.list()).toHaveLength(4)
    expect(await library.sources.list()).toEqual(expect.arrayContaining(manual))
  })

  it('stages each PR and the code once, again only when something changed', async () => {
    const sources = new Sources(database.db)
    const { state, github } = fakeGitHub()
    await sources.add(REPO, github)
    await sources.syncAll(github)
    expect((await sources.pending(50)).map(item => [item.kind, item.state]).sort()).toEqual([['code_snapshot', null], ['pull_request', 'merged'], ['pull_request', 'open']])

    // Absorbed, then synced again with nothing new: nothing comes back
    await sources.mark((await sources.pending(50)).map(item => item.id), 'absorbed', null)
    await sources.syncAll(github)
    expect(await sources.pendingCount()).toBe(0)

    // The open PR merges and the branch moves: both are staged again
    state.pulls[1] = { ...state.pulls[1]!, state: 'closed', merged_at: '2026-11-05T00:00:00Z', updated_at: '2026-11-05T00:00:00Z', closed_at: '2026-11-05T00:00:00Z' }
    state.head = 'bbbbbbb2'
    await sources.syncAll(github)
    expect((await sources.pending(50)).map(item => [item.kind, item.state]).sort()).toEqual([['code_change', null], ['pull_request', 'merged']])
    expect((await sources.list()).every(source => source.lastError === null && source.lastSyncedAt)).toBe(true)
  })
})

// A runner as the hub sees it, with the agent capability for Library. It
// answers GitHub reads from the fake and forwards its agent's tool calls.
function fakeRunner(hub: StableHub, github: GitHubReader, runnerId = 'm1', runtimes = ['claude-code']) {
  const started: Extract<AgentAppMessage, { type: 'agent.start' }>[] = []
  const results = new Map<string, (answer: Extract<AgentAppMessage, { type: 'tool.result' }>) => void>()
  const send = (message: AgentRunnerMessage) => connection.onMessage(JSON.stringify({ type: 'app', app: 'library', message } satisfies RunnerToStable))
  const connection = hub.connect({
    send: (data) => {
      const wire = JSON.parse(data) as StableToRunner
      if (wire.type !== 'app') return
      const message = wire.message as AgentAppMessage
      if (message.type === 'agent.start') started.push(message)
      if (message.type === 'tool.result') results.get(message.callId)?.(message)
      if (message.type === 'job.request' && message.job.kind === 'github') {
        void github.read(message.job.path).then(
          data => send({ type: 'job.result', jobId: message.jobId, ok: true, result: { kind: 'github', data } }),
          (error: Error) => send({ type: 'job.result', jobId: message.jobId, ok: false, error: error.message })
        )
      }
    },
    close: () => {}
  }, { kind: 'open' })
  const hello = { type: 'hello', protocol: STABLE_PROTOCOL_VERSION, runnerId, name: runnerId, commit: 'abc', slots: 2, runtimes, roles: ['pm'], apps: { library: { toolContract: AGENT_CONTRACT, activeRuns: [] } } }
  return {
    started,
    send,
    hello: () => connection.onMessage(JSON.stringify(hello)),
    // A tool call from the turn's agent, and the library's answer
    call: (turn: { turnId: string, epoch: number }, tool: string, input: unknown) => new Promise<Extract<AgentAppMessage, { type: 'tool.result' }>>((resolve) => {
      const callId = `call-${Math.random()}`
      results.set(callId, resolve)
      send({ type: 'tool.call', turnId: turn.turnId, epoch: turn.epoch, callId, tool, input })
    })
  }
}

const ok = (answer: Extract<AgentAppMessage, { type: 'tool.result' }>) => {
  if (!answer.ok) throw new Error(answer.error)
  return answer.result as Record<string, unknown>
}

describe('the librarian', () => {
  it.each([false, true])('seeds the librarian just once (upgrade: %s)', async (upgrade) => {
    const { db } = database
    if (upgrade) {
      await db.insert(schema.settings).values({ key: 'defaultAgentsSeeded', value: true })
      await db.insert(schema.agents).values({ name: 'Sage', role: 'developer' })
    }
    const role = eq(schema.agents.role, 'librarian')
    const roster = () => db.select().from(schema.agents).where(role)
    await new Library({ db, ...(upgrade && { runtime: 'codex' }) }).init()
    const runtime = upgrade ? 'codex' : 'claude-code'
    expect(await roster()).toMatchObject([{ runtime, concurrency: 1 }])
    await db.update(schema.agents).set({ name: 'Keeper' }).where(role)
    await new Library({ db, runtime: 'antigravity' }).init()
    expect(await roster()).toMatchObject([{ name: 'Keeper', runtime }])
    await db.delete(schema.agents).where(role)
    await new Library({ db }).init()
    expect(await roster()).toEqual([])
  })

  it('stages while paused, then places one turn at a time using the latest settings', async () => {
    const { db } = database
    const hub = new StableHub({ commit: 'abc' })
    const library = new Library({ db, syncMinutes: 0 })
    await library.init()
    const role = eq(schema.agents.role, 'librarian')
    const model = CHAT_MODELS.codex[0]!.id
    await db.update(schema.agents).set({ paused: true, concurrency: 5 }).where(role)
    library.librarian.embed(hub)
    const { github } = fakeGitHub()
    const claude = fakeRunner(hub, github)
    const codex = fakeRunner(hub, github, 'm2', ['codex'])
    await claude.hello()
    await codex.hello()
    await library.sources.add(REPO, github)
    await library.sync()
    expect(await library.sources.pendingCount(REPO)).toBeGreaterThan(0)
    expect([...claude.started, ...codex.started]).toHaveLength(0)

    await db.update(schema.agents).set({ paused: false, runtime: 'codex', model }).where(role)
    await Promise.all([library.dispatch(), library.dispatch()])
    await library.dispatch()
    expect(codex.started).toMatchObject([{ runtime: 'codex', model }])
    const turn = codex.started[0]!
    await db.update(schema.agents).set({ paused: true, runtime: 'claude-code' }).where(role)
    await library.sync()
    expect(library.librarian.busy).toBe(true)
    codex.send({ type: 'agent.ended', turnId: turn.turnId, epoch: turn.epoch, exit: { kind: 'exited', code: 0 }, agentSessionId: null })
    await vi.waitFor(() => expect(library.librarian.busy).toBe(false))
    await library.dispatch()
    expect(claude.started).toHaveLength(0)

    // Resuming without a sync uses the new CLI and drops the stale model.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      library.start()
      await db.update(schema.agents).set({ paused: false }).where(role)
      await vi.advanceTimersByTimeAsync(15_000)
      await vi.waitFor(() => expect(claude.started).toMatchObject([{ runtime: 'claude-code', model: null }]))
    } finally {
      library.stop()
      vi.useRealTimers()
    }
  })

  it('uses settings saved while the prompt is prepared: a pause starts nothing, a resume the latest CLI and model', async () => {
    const { db } = database
    const hub = new StableHub({ commit: 'abc' })
    const library = new Library({ db, syncMinutes: 0 })
    await library.init()
    const role = eq(schema.agents.role, 'librarian')
    const model = CHAT_MODELS.codex[0]!.id
    await db.update(schema.agents).set({ paused: true }).where(role)
    library.librarian.embed(hub)
    const { github } = fakeGitHub()
    const claude = fakeRunner(hub, github)
    const codex = fakeRunner(hub, github, 'm2', ['codex'])
    await claude.hello()
    await codex.hello()
    await library.sources.add(REPO, github)
    await library.sync()
    await db.update(schema.agents).set({ paused: false }).where(role)

    // Holds prompt preparation open, as slow queries would
    const projects = library.pages.projects.bind(library.pages)
    const held = () => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const reached = new Promise<void>((resolve) => {
        vi.spyOn(library.pages, 'projects').mockImplementationOnce(async () => {
          resolve()
          await gate
          return projects()
        })
      })
      return { reached, release }
    }

    let hold = held()
    let dispatched = library.dispatch()
    await hold.reached
    await db.update(schema.agents).set({ paused: true }).where(role)
    hold.release()
    expect(await dispatched).toBeNull()
    expect([...claude.started, ...codex.started]).toHaveLength(0)
    expect(await db.select().from(schema.libraryTurns)).toHaveLength(0)

    hold = held()
    dispatched = library.dispatch()
    await hold.reached
    await db.update(schema.agents).set({ paused: false, runtime: 'codex', model }).where(role)
    hold.release()
    expect(await dispatched).toBeTruthy()
    expect(claude.started).toHaveLength(0)
    expect(codex.started).toMatchObject([{ runtime: 'codex', model }])
    library.stop()
  })

  it('waits for an agent edit holding the row lock before it reserves a turn', async ({ skip }) => {
    requireDatabase('postgres', { skip })
    const handle = (await createTestDatabase('postgres'))!
    const { db } = handle
    const library = new Library({ db, syncMinutes: 0 })
    try {
      const hub = new StableHub({ commit: 'abc' })
      await library.init()
      const role = eq(schema.agents.role, 'librarian')
      await db.update(schema.agents).set({ paused: true }).where(role)
      library.librarian.embed(hub)
      const { github } = fakeGitHub()
      const runner = fakeRunner(hub, github)
      await runner.hello()
      await library.sources.add(REPO, github)
      await library.sync()
      await db.update(schema.agents).set({ paused: false }).where(role)

      // A pause as Factory's patchAgent saves it: under the agent's row lock
      const dispatched = await db.transaction(async (tx) => {
        await tx.select().from(schema.agents).where(role).for('update')
        await tx.update(schema.agents).set({ paused: true }).where(role)
        const pending = library.dispatch()
        // Asked outside the transaction, which would see its own first snapshot
        await expect.poll(async () => {
          const [waiting] = await db.select({ n: sql<number>`count(*)::int` }).from(sql`pg_stat_activity`)
            .where(sql`datname = current_database() and wait_event_type = 'Lock'`)
          return waiting!.n
        }).toBe(1)
        // Wrapped, so the transaction commits without awaiting the dispatch
        return { pending }
      })
      expect(await dispatched.pending).toBeNull()
      expect(runner.started).toHaveLength(0)
      expect(await db.select().from(schema.libraryTurns)).toHaveLength(0)
    } finally {
      library.stop()
      await handle.close()
    }
  })

  it('starts the first survey when a runner arrives after an offline sweep', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const { db } = database
    await db.insert(schema.projects).values({ name: 'Widgets', slug: 'widgets', prefix: 'WID', repository: REPO, defaultBranch: 'develop' })
    const library = new Library({ db })
    await library.init()
    library.librarian.embed(hub)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      library.start()
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await library.sources.list()).toHaveLength(2)
      const { github, reads } = fakeGitHub()
      const runner = fakeRunner(hub, github)
      await runner.hello()
      await vi.waitFor(() => expect(library.librarian.canRead()).toBe(true))
      await vi.advanceTimersByTimeAsync(15_000)
      await vi.waitFor(() => expect(runner.started).toHaveLength(1))
      expect(runner.started[0]!.workspace).toEqual({ kind: 'checkout', repository: REPO, ref: 'develop' })
      expect(reads).not.toContain(`repos/${REPO}`)
    } finally {
      library.stop()
      vi.useRealTimers()
    }
  })

  it('allows GitHub reads but places no librarian turn on a paused runner', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const library = new Library({ db: database.db, syncMinutes: 0 })
    await library.init()
    library.librarian.embed(hub)
    const runner = fakeRunner(hub, fakeGitHub().github)
    await runner.hello()
    await hub.pause('m1')
    expect(await library.librarian.read(`repos/${REPO}`)).toMatchObject({ full_name: REPO })
    const request = { repository: REPO, branch: 'main', tools: [], prompt: '', systemPrompt: '', itemCount: 1 }
    const settings = async () => ({ runtime: 'claude-code', model: null })
    expect(await library.librarian.start(request, settings)).toBeNull()
    expect(runner.started).toHaveLength(0)
    await hub.resume('m1')
    expect(await library.librarian.start(request, settings)).toBeTruthy()
    expect(runner.started).toHaveLength(1)
    library.stop()
  })

  it('syncs through a runner, then takes a turn that turns staged items into pages', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const library = new Library({ db: database.db, syncMinutes: 0 })
    await library.init()
    library.librarian.embed(hub)
    const { github } = fakeGitHub()
    const runner = fakeRunner(hub, github)
    await runner.hello()
    await vi.waitFor(() => expect(library.librarian.canRead()).toBe(true))

    await library.addSource(REPO)
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    const turn = runner.started[0]!
    expect(turn.model).toBeNull()
    expect(turn.workspace).toEqual({ kind: 'checkout', repository: REPO, ref: 'main' })
    expect(turn.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['library_staged', 'library_write_page', 'library_search']))

    // The agent works through its tools, which the runner forwards
    const staged = ok(await runner.call(turn, 'library_staged', { repository: REPO })) as { items: { id: string, kind: string, state: string | null }[] }
    expect(staged.items).toHaveLength(3)
    expect(staged.items.every(item => (item as { project?: string }).project === 'widgets')).toBe(true)
    const merged = staged.items.find(item => item.state === 'merged')!
    const open = staged.items.find(item => item.state === 'open')!
    ok(await runner.call(turn, 'library_write_page', {
      path: 'architecture/runner-network', title: 'The runner network', summary: 'How runners join Stable, and what is changing.',
      sections: [
        { heading: 'Runners dial Stable', body: 'Every runner dials out to Stable.', status: 'established', sources: [merged.id] },
        { heading: 'Library', body: 'A documentation store is being added.', status: 'in_progress', sources: [open.id] }
      ],
      reason: 'From #7 and #8'
    }))
    expect(ok(await runner.call(turn, 'library_mark', { itemIds: staged.items.map(item => item.id), status: 'absorbed' }))).toEqual({ marked: 3 })
    runner.send({ type: 'agent.events', turnId: turn.turnId, epoch: turn.epoch, events: [{ type: 'message', text: 'Wrote architecture/runner-network.' }] })
    runner.send({ type: 'agent.ended', turnId: turn.turnId, epoch: turn.epoch, exit: { kind: 'exited', code: 0 }, agentSessionId: 'sess' })
    await vi.waitFor(async () => expect((await library.librarian.recent())[0]).toMatchObject({ state: 'ended', summary: 'Wrote architecture/runner-network.', error: null }))

    // Its page names the PRs it came from; a stale call is refused
    // It went to the repository's project, without the agent saying so
    const page = await library.pages.get('widgets', 'architecture/runner-network')
    expect(Object.values(page!.items).map(item => item.title).sort()).toEqual(['#7 Add the runner network', '#8 Library'])
    expect((await runner.call(turn, 'library_staged', {})).ok).toBe(false)
    expect((await library.status()).sources.map(source => source.items)).toEqual([{ pending: 0, absorbed: 1, discarded: 0 }, { pending: 0, absorbed: 2, discarded: 0 }])
  })

  it('logs who read what, and only lets a reader read', async () => {
    const library = new Library({ db: database.db, syncMinutes: 0 })
    await library.pages.write(null, { path: 'overview', title: 'Overview', summary: 'What Corral is.', sections: [{ heading: 'Corral', body: 'A software factory of agents.', status: 'established', sources: [] }], reason: 'First' }, null)
    const read = (tool: string, input: unknown) => callTool(library.tools, { tool, input, context: outside }, library.hooks)
    expect(await read('library_search', { query: 'software factory' })).toMatchObject({ ok: true, result: { hits: [expect.objectContaining({ path: 'overview' })] } })
    expect(await read('library_search', { query: 'kubernetes' })).toMatchObject({ ok: true, result: { hits: [] } })
    // A loose match on a word isn't finding what was asked for
    await read('library_search', { query: 'corral on kubernetes' })
    await read('library_read', { project: null, path: 'overview' })
    expect(await read('library_write_page', { path: 'x', title: 'x', summary: 'x', sections: [], reason: 'x' })).toMatchObject({ ok: false })
    const reads = await library.reads.list(10)
    expect(reads.map(r => [r.tool, r.reader, r.results.length])).toEqual([['library_read', 'Laptop (claude-code)', 1], ['library_search', 'Laptop (claude-code)', 1], ['library_search', 'Laptop (claude-code)', 0], ['library_search', 'Laptop (claude-code)', 1]])
    expect(await library.reads.insights(7, new Date(0))).toMatchObject({ searchesThatFoundNothing: expect.arrayContaining([{ query: 'kubernetes', times: 1 }, { query: 'corral on kubernetes', times: 1 }]), mostRead: [{ project: null, path: 'overview', times: 1 }] })
  })

  it('sums up the Library for its dashboard: its size, how it is read, and how it grew', async () => {
    const library = new Library({ db: database.db, syncMinutes: 0 })
    const section = (status: 'established' | 'in_progress', body: string) => ({ heading: 'Part', body, status, sources: [] })
    await database.db.insert(schema.libraryProjects).values({ key: 'corral', repository: 'acme/corral', name: 'corral' })
    await library.pages.write(null, { path: 'overview', title: 'Overview', summary: 'What Corral is.', sections: [section('established', 'A software factory of agents.')], reason: 'First' }, null)
    await library.pages.write('corral', { path: 'architecture/stable', title: 'Stable', summary: 'The runner network.', sections: [section('established', 'Runners dial Stable.'), section('in_progress', 'Library gets a capability.')], reason: 'First' }, null)
    const read = (tool: string, input: unknown, context = outside) => callTool(library.tools, { tool, input, context }, library.hooks)
    await read('library_search', { query: 'software factory' })
    await read('library_search', { query: 'kubernetes' })
    await read('library_read', { project: 'corral', path: 'architecture/stable' })
    await read('library_read', { project: 'corral', path: 'architecture/stable' }, { ...outside, caller: { kind: 'run', app: 'factory', runId: 'r1', role: 'developer' } })
    // The librarian's own reads aren't readers' reads
    const librarian = { ...outside, caller: { kind: 'run' as const, app: 'library', runId: 't1', role: 'librarian' }, toolsets: ['library.read', 'library.curate'] }
    await read('library_read', { project: null, path: 'overview' }, librarian)
    await read('library_search', { query: 'software factory' }, librarian)
    await read('library_search', { query: 'helm' }, librarian)

    const dashboard = await library.dashboard(7)
    expect(dashboard).toMatchObject({
      days: 7, pages: 2, sections: 3,
      statuses: { established: 2, in_progress: 1, proposed: 0, superseded: 0 },
      projects: [expect.objectContaining({ project: 'corral', name: 'corral', pages: 1 }), expect.objectContaining({ project: null, name: 'Top level', pages: 1 })],
      reads: { total: 4, window: 4, previous: 0, searches: 2, emptySearches: 1 },
      mostRead: [{ project: 'corral', path: 'architecture/stable', title: 'Stable', reads: 2 }],
      searchesThatFoundNothing: [{ query: 'kubernetes', times: 1 }]
    })
    expect(dashboard.words).toBeGreaterThan(15)
    expect(dashboard.reads.byDay).toHaveLength(7)
    expect(dashboard.reads.byDay.at(-1)).toMatchObject({ inCorral: 1, outside: 3 })
    // Searches per day: one that found something and one that didn't, today
    expect(dashboard.reads.searchesByDay).toHaveLength(7)
    expect(dashboard.reads.searchesByDay.map(day => day.date)).toEqual(dashboard.reads.byDay.map(day => day.date))
    expect(dashboard.reads.searchesByDay.map(({ answered, unanswered }) => [answered, unanswered])).toEqual([...Array.from({ length: 6 }, () => [0, 0]), [1, 1]])
    expect(dashboard.growth.map(day => day.pages)).toEqual([0, 0, 0, 0, 0, 0, 2])
  })
})
