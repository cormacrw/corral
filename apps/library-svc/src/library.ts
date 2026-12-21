import { callTool, toolSpec, type AppTool, type AppToolContext, type ToolHooks } from '@corral/app-tools'
import { LIBRARY_CURATE_TOOLSET, LIBRARY_READ_TOOLSET, type LibraryDashboard, type LibraryDashboardWindow, type LibraryStatus } from '@corral/contracts'
import { CHAT_MODELS, DEFAULT_AGENT_RUNTIME, isAgentPaused, type AgentRuntime } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { eq } from 'drizzle-orm'
import { ensureLibrarian } from './bootstrap.ts'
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
  // Initial CLI on install or upgrade only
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
  readonly readTools: AppTool[]
  readonly hooks: ToolHooks
  #syncMinutes: number
  #seedRuntime: string
  #db: Database
  #now: () => Date
  #syncDue = true
  #timer: NodeJS.Timeout | null = null
  #sweepTimer: NodeJS.Timeout | null = null
  #syncing: Promise<void> | null = null
  #syncAgain = false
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
    this.readTools = this.tools.filter(tool => tool.toolset === LIBRARY_READ_TOOLSET)
    // Every read through the tools is logged, whoever calls them
    this.hooks = { onCall: call => this.reads.record(call) }
    this.#syncMinutes = options.syncMinutes ?? 15
    this.#seedRuntime = options.runtime ?? DEFAULT_AGENT_RUNTIME
    this.librarian.setHandlers({
      toolCall: (turnId, tool, input) => this.#librarianCall(turnId, tool, input),
      ended: (turnId) => {
        this.#turnProjects.delete(turnId)
        void this.dispatch().catch(error => console.error('Library: starting the librarian failed', error))
      },
      available: () => void this.dispatch().catch(error => console.error('Library: starting the librarian failed', error))
    })
  }

  async init(): Promise<void> {
    await ensureLibrarian(this.#db, this.#seedRuntime)
    await this.librarian.init()
    await this.sources.reconcile()
  }

  // Syncs on a timer, the first soon after start, once a runner is there to read GitHub
  start(): void {
    if (!this.#sweepTimer) {
      this.#sweepTimer = setInterval(() => void this.#sweep().catch(error => console.error('Library: sweep failed', error)), 15_000)
      this.#sweepTimer.unref()
    }
    if (this.#syncMinutes <= 0 || this.#timer) return
    this.#timer = setInterval(() => void this.sync(), this.#syncMinutes * 60_000)
    this.#timer.unref()
  }

  async #sweep(): Promise<void> {
    await this.librarian.sweep()
    if (await this.sources.reconcile()) this.#syncDue = true
    if (this.#syncMinutes > 0 && this.#syncDue && this.librarian.canRead()) await this.sync()
    // Pick up resumes even when scheduled GitHub reads are disabled.
    else await this.dispatch()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    if (this.#sweepTimer) clearInterval(this.#sweepTimer)
    this.#timer = null
    this.#sweepTimer = null
    this.librarian.detach()
  }

  get syncing(): boolean {
    return this.#syncing !== null
  }

  // Every source, then the librarian if anything is waiting. One at a time.
  sync(): Promise<void> {
    if (this.#syncing) {
      this.#syncAgain = true
      return this.#syncing
    }
    this.#syncing = (async () => {
      try {
        do {
          this.#syncAgain = false
          await this.sources.reconcile()
          this.#syncDue = !this.librarian.canRead()
          if (!this.#syncDue) await this.sources.syncAll(this.librarian)
          await this.dispatch()
        } while (this.#syncAgain)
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
      const prompt = librarianPrompt(oldest.repository, oldest.branch, pending, project, (await this.pages.projects()).map(p => p.key))
      // Settings are read last, with the turn's reservation, so a pause or a
      // provider or model edit saved while the prompt was built still counts
      const turnId = await this.librarian.start({
        repository: oldest.repository,
        branch: oldest.branch,
        itemCount: pending,
        prompt,
        systemPrompt: LIBRARIAN_SYSTEM_PROMPT,
        tools: this.tools.map(tool => toolSpec(LIBRARY_APP, tool))
      }, async (tx) => {
        const [agent] = await tx.select().from(schema.agents).where(eq(schema.agents.role, 'librarian')).limit(1).for('update')
        if (!agent || isAgentPaused(agent, this.#now())) return null
        const runtime = agent.runtime as AgentRuntime
        // An unknown model (one saved for another CLI) means the CLI's default
        return { runtime, model: CHAT_MODELS[runtime]?.some(item => item.id === agent.model) ? agent.model : null }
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
