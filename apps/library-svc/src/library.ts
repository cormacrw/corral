import { callTool, toolSpec, type AppTool, type AppToolContext, type ToolHooks } from '@corral/app-tools'
import { LIBRARY_CURATE_TOOLSET, LIBRARY_READ_TOOLSET, type LibraryDashboard, type LibraryDashboardWindow, type LibraryStatus } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import type { Database } from '@corral/db'
import { libraryDashboard } from './dashboard.ts'
import { LIBRARY_APP } from '@corral/contracts/app-links'
import { Librarian } from './librarian.ts'
import { Pages } from './pages.ts'
import { LIBRARIAN_SYSTEM_PROMPT, librarianPrompt } from './prompts.ts'
import { Reads } from './reads.ts'
import { Sources } from './sources.ts'
import { libraryTools } from './tools.ts'

export interface LibraryOptions {
  db: Database
  now?: () => Date
  // How often every source syncs; 0 syncs only on request
  syncMinutes?: number
  // The CLI the librarian runs on (D18)
  runtime?: string
}

// Library (D38, docs/library.md): sources and staging, the pages, the read
// log, the librarian's turns and the tools, wired together. Embedded in the
// Factory server or standalone (apps/library-svc), as Reins is.
export class Library {
  readonly pages: Pages
  readonly sources: Sources
  readonly reads: Reads
  readonly librarian: Librarian
  readonly tools: AppTool[]
  readonly hooks: ToolHooks
  #syncMinutes: number
  #runtime: string
  #db: Database
  #now: () => Date
  #timer: NodeJS.Timeout | null = null
  #syncing: Promise<void> | null = null
  #dispatching = false
  // Each librarian turn's project: where its pages go unless it says otherwise
  #turnProjects = new Map<string, string | null>()

  constructor(options: LibraryOptions) {
    const now = options.now ?? (() => new Date())
    this.#db = options.db
    this.#now = now
    this.pages = new Pages(options.db, now)
    this.sources = new Sources(options.db, now)
    this.reads = new Reads(options.db)
    this.librarian = new Librarian(options.db, now)
    this.tools = libraryTools({ pages: this.pages, sources: this.sources, reads: this.reads, now })
    // Every read through the tools is logged, whoever calls them
    this.hooks = { onCall: call => this.reads.record(call) }
    this.#syncMinutes = options.syncMinutes ?? 15
    this.#runtime = options.runtime ?? DEFAULT_AGENT_RUNTIME
    this.librarian.setHandlers({
      toolCall: (turnId, tool, input) => this.#librarianCall(turnId, tool, input),
      ended: () => void this.dispatch().catch(error => console.error('Library: starting the librarian failed', error))
    })
  }

  async init(): Promise<void> {
    await this.librarian.init()
  }

  // Syncs on a timer, the first soon after start, once a runner is there to read GitHub
  start(): void {
    if (this.#syncMinutes <= 0 || this.#timer) return
    const first = setTimeout(() => void this.sync(), 15_000)
    first.unref()
    this.#timer = setInterval(() => void this.sync(), this.#syncMinutes * 60_000)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  get syncing(): boolean {
    return this.#syncing !== null
  }

  // Every source, then the librarian if anything is waiting. One at a time.
  sync(): Promise<void> {
    this.#syncing ??= (async () => {
      try {
        if (this.librarian.canRead()) await this.sources.syncAll(this.librarian)
        await this.dispatch()
      } catch (error) {
        console.error('Library: sync failed', error)
      } finally {
        this.#syncing = null
      }
    })()
    return this.#syncing
  }

  // A librarian turn for the repository whose item has waited longest
  async dispatch(): Promise<string | null> {
    if (this.#dispatching || this.librarian.busy) return null
    this.#dispatching = true
    try {
      const [oldest] = await this.sources.pending(1)
      if (!oldest) return null
      const pending = await this.sources.pendingCount(oldest.repository)
      const project = await this.sources.projectOf(oldest.repository)
      const turnId = await this.librarian.start({
        repository: oldest.repository,
        branch: oldest.branch,
        itemCount: pending,
        prompt: librarianPrompt(oldest.repository, oldest.branch, pending, project, (await this.pages.projects()).map(p => p.key)),
        systemPrompt: LIBRARIAN_SYSTEM_PROMPT,
        tools: this.tools.map(tool => toolSpec(LIBRARY_APP, tool)),
        runtime: this.#runtime
      })
      if (turnId) this.#turnProjects.set(turnId, project)
      return turnId
    } finally {
      this.#dispatching = false
    }
  }

  async status(): Promise<LibraryStatus> {
    return { sources: await this.sources.list(), turns: await this.librarian.recent(), syncing: this.syncing }
  }

  dashboard(days: LibraryDashboardWindow): Promise<LibraryDashboard> {
    return libraryDashboard(this.#db, days, this.#now())
  }

  async addSource(repository: string) {
    const added = await this.sources.add(repository, this.librarian)
    void this.sync()
    return added
  }

  async #librarianCall(turnId: string, tool: string, input: unknown): Promise<unknown> {
    const context: AppToolContext = {
      caller: { kind: 'run', app: LIBRARY_APP, runId: turnId, role: 'librarian' },
      toolsets: [LIBRARY_READ_TOOLSET, LIBRARY_CURATE_TOOLSET],
      // The Library project the turn files pages under by default
      projectId: this.#turnProjects.get(turnId) ?? null,
      conversationId: null,
      actor: { kind: 'system', component: 'server' }
    }
    const outcome = await callTool(this.tools, { tool, input, context }, this.hooks)
    if (outcome.ok === true) return outcome.result
    throw new Error(outcome.ok ? `${tool} asked for a confirmation, which the librarian can't give` : outcome.error)
  }
}
