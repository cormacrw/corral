import { LIBRARY_APP } from '@corral/contracts/app-links'
import type { LibraryTurn } from '@corral/contracts'
import { schema, type Database, type Executor } from '@corral/db'
import { emptyStatus, STABLE_PROTOCOL_VERSION, type ActiveRun, type AppPeer, type AppSession, type RunnerStatus, type StableHub } from '@corral/stable'
import { agentRunnerMessageSchema, type AgentAppMessage, type AgentExit, type AgentRunnerMessage, type AppToolSpec } from '@corral/stable-protocol/agent'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import type { RunEvent } from '@corral/stable-protocol/events'
import { protocolMessageType } from '@corral/stable-protocol/protocol'
import { desc, eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { GitHubReader } from './sources.ts'

const { libraryTurns: turns } = schema

// The librarian on the Stable network (D36, D38): its agent turns, placed
// on runners taking `pm` through the runner's agent capability, one at a
// time, and GitHub reads as the capability's `github` jobs. Attaches to a hub
// in this process (embedded in Factory's server) or links to the Stable
// service, as Reins does.

export const LIBRARIAN_RUNNER_ROLE = 'pm'
const TURN_TIMEOUT_SECONDS = 30 * 60
const GITHUB_TIMEOUT_MS = 90_000
// A runner that hasn't listed a running turn for this long has lost it
const LOST_AFTER_MS = 90_000
// Transcripts stop growing here, so a turn row stays a sensible size
const MAX_EVENTS = 4000

export interface TurnRequest {
  repository: string
  branch: string
  itemCount: number
  prompt: string
  systemPrompt: string
  tools: AppToolSpec[]
}

// The CLI and model a turn runs on; null starts nothing (paused, or no agent)
export interface TurnSettings {
  runtime: string
  model: string | null
}

// Reads the librarian's settings inside the transaction that records the turn
// as running, holding the agent's row lock as Factory's patchAgent does
export type TurnSettingsReader = (tx: Executor) => Promise<TurnSettings | null>

export interface LibrarianHandlers {
  toolCall(turnId: string, tool: string, input: unknown): Promise<unknown>
  ended(turnId: string): void
  available?(): void
}

interface Running {
  id: string
  epoch: number
  runnerId: string
  startedAt: number
  lastSeenAt: number
}

function exitError(exit: AgentExit): string | null {
  switch (exit.kind) {
    case 'exited': return exit.code === 0 ? null : `The agent exited with code ${exit.code}`
    case 'stopped': return exit.reason ?? 'The turn was stopped'
    case 'runner_shutdown': return 'The runner shut down and stopped the agent'
    case 'timed_out': return 'The turn hit its time limit'
    case 'signalled': return `The agent was killed by ${exit.signal}`
    case 'rate_limited': return `The agent hit a usage limit${exit.resetsAt ? ` until ${exit.resetsAt}` : ''}`
    case 'error': return exit.message
  }
}

const lastMessage = (events: unknown[]) => (events as RunEvent[]).filter((e): e is Extract<RunEvent, { type: 'message' }> => e.type === 'message').at(-1)?.text ?? null

export class Librarian implements GitHubReader {
  #db: Database
  #now: () => Date
  #handlers: LibrarianHandlers | null = null
  #session: AppSession | null = null
  #status: RunnerStatus = emptyStatus(STABLE_PROTOCOL_VERSION)
  #reconciled = new Set<string>()
  #running: Running | null = null
  #starting = false
  #jobs = new Map<string, { resolve: (data: unknown) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, runnerId: string }>()
  #queue: Promise<void> = Promise.resolve()

  constructor(db: Database, now: () => Date = () => new Date()) {
    this.#db = db
    this.#now = now
  }

  setHandlers(handlers: LibrarianHandlers): void {
    this.#handlers = handlers
  }

  // A turn left running when Library last stopped can't be known to be alive
  async init(): Promise<void> {
    await this.#db.update(turns).set({ state: 'ended', error: 'Library restarted during this turn', endedAt: this.#now() }).where(eq(turns.state, 'running'))
  }

  embed(hub: Pick<StableHub, 'attach'>): this {
    this.#session?.detach()
    this.#session = hub.attach(LIBRARY_APP, AGENT_CONTRACT, this.peer)
    return this
  }

  link(session: AppSession): this {
    this.#session?.detach()
    this.#session = session
    return this
  }

  detach(): void {
    this.#session?.detach()
    this.#session = null
    this.#reconciled.clear()
    for (const [jobId, job] of this.#jobs) {
      clearTimeout(job.timer)
      this.#jobs.delete(jobId)
      job.reject(new Error('Library stopped'))
    }
  }

  get busy(): boolean {
    return this.#running !== null
  }

  // Runners that can take a turn now, emptiest first
  #available(runtime?: string) {
    const free = (r: RunnerStatus['runners'][number]) =>
      r.slots - (r.slotsInUseElsewhere ?? 0) - (this.#running?.runnerId === r.id ? 1 : 0)
    return this.#status.runners
      .filter(r => r.online && this.#reconciled.has(r.id) && !r.draining && !r.toolContractReason && (r.apps ?? [LIBRARY_APP]).includes(LIBRARY_APP))
      .filter(r => !runtime || (!r.paused && r.roles.includes(LIBRARIAN_RUNNER_ROLE) && r.runtimes.includes(runtime) && free(r) > 0))
      .sort((a, b) => free(b) - free(a))
  }

  canRead(): boolean {
    return this.#available().length > 0
  }

  // ── GitHub, through a runner's gh (D8) ─────────────────────────────

  read(path: string): Promise<unknown> {
    const runner = this.#available()[0]
    if (!runner || !this.#session) return Promise.reject(new Error('No runner is online to read GitHub with'))
    const jobId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#jobs.delete(jobId)
        reject(new Error(`GitHub didn't answer within ${GITHUB_TIMEOUT_MS / 1000}s: ${path}`))
      }, GITHUB_TIMEOUT_MS)
      timer.unref()
      this.#jobs.set(jobId, { resolve, reject, timer, runnerId: runner.id })
      if (!this.#send(runner.id, { type: 'job.request', jobId, job: { kind: 'github', path } })) {
        clearTimeout(timer)
        this.#jobs.delete(jobId)
        reject(new Error('The runner went away'))
      }
    })
  }

  // ── turns ───────────────────────────────────────────────────────────

  // Starts a turn if none is running and a runner can take it; null when it
  // can't. The settings are read and the turn recorded as running in one
  // transaction under the agent's row lock, committed before anything is sent:
  // an edit either lands first and is used, or finds the turn already running.
  async start(request: TurnRequest, settings: TurnSettingsReader): Promise<string | null> {
    if (this.#running || this.#starting) return null
    this.#starting = true
    let placed: { settings: TurnSettings, running: Running } | null
    try {
      placed = await this.#db.transaction(async (tx) => {
        const chosen = await settings(tx)
        if (!chosen) return null
        const runner = this.#available(chosen.runtime)[0]
        if (!runner) return null
        const id = randomUUID()
        const now = this.#now()
        await tx.insert(turns).values({ id, state: 'running', runnerId: runner.id, epoch: 1, repository: request.repository, itemCount: request.itemCount, startedAt: now })
        return { settings: chosen, running: { id, epoch: 1, runnerId: runner.id, startedAt: now.getTime(), lastSeenAt: now.getTime() } }
      })
      if (!placed) return null
      this.#running = placed.running
    } finally {
      this.#starting = false
    }
    const { id, runnerId } = placed.running
    this.#inUse()
    const sent = this.#send(runnerId, {
      type: 'agent.start',
      turnId: id,
      epoch: 1,
      runtime: placed.settings.runtime,
      model: placed.settings.model,
      prompt: request.prompt,
      fallbackPrompt: null,
      systemPrompt: request.systemPrompt,
      resumeSessionId: null,
      warm: null,
      workspace: { kind: 'checkout', repository: request.repository, ref: request.branch },
      tools: request.tools,
      timeoutSeconds: TURN_TIMEOUT_SECONDS
    })
    if (!sent) {
      await this.#end(id, null, 'The runner went away before the turn started')
      return null
    }
    return id
  }

  stop(reason: string): boolean {
    const running = this.#running
    if (!running) return false
    if (!this.#send(running.runnerId, { type: 'agent.stop', turnId: running.id, reason })) {
      void this.#end(running.id, { kind: 'stopped', reason }, reason)
    }
    return true
  }

  async sweep(): Promise<void> {
    const running = this.#running
    if (!running) return
    const elapsed = this.#now().getTime() - running.lastSeenAt
    if (elapsed > LOST_AFTER_MS) {
      await this.#end(running.id, null, 'The runner stopped reporting on this turn')
    }
  }

  async recent(limit = 20): Promise<LibraryTurn[]> {
    const rows = await this.#db.select({ id: turns.id, state: turns.state, repository: turns.repository, itemCount: turns.itemCount, summary: turns.summary, error: turns.error, startedAt: turns.startedAt, endedAt: turns.endedAt })
      .from(turns).orderBy(desc(turns.startedAt)).limit(limit)
    return rows.map(row => ({ ...row, startedAt: row.startedAt.toISOString(), endedAt: row.endedAt?.toISOString() ?? null }))
  }

  async transcript(id: string): Promise<unknown[] | null> {
    const [row] = await this.#db.select({ events: turns.events }).from(turns).where(eq(turns.id, id))
    return row?.events ?? null
  }

  // ── what Stable tells Library ──────────────────────────────────────

  readonly peer: AppPeer = {
    runnerConnected: async (runnerId, activeRuns) => {
      this.#reconciled.add(runnerId)
      this.#reconcile(runnerId, activeRuns, true)
    },
    runnerHeartbeat: (runnerId, activeRuns) => this.#reconcile(runnerId, activeRuns, false),
    runnerDisconnected: (runnerId) => {
      this.#reconciled.delete(runnerId)
      for (const [jobId, job] of this.#jobs) {
        if (job.runnerId !== runnerId) continue
        clearTimeout(job.timer)
        this.#jobs.delete(jobId)
        job.reject(new Error('The runner disconnected'))
      }
      if (this.#running?.runnerId === runnerId) void this.#end(this.#running.id, null, 'The runner disconnected during the turn')
    },
    message: (runnerId, raw) => {
      const parsed = agentRunnerMessageSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn(`Agent protocol error (runner → library, ${protocolMessageType(raw)}): ${parsed.error.message}`)
        return
      }
      const message = parsed.data
      // Job results and tool calls run independently of the event/end queue so neither blocks the other
      if (message.type === 'job.result') {
        this.#finishJob(message, runnerId)
        return
      }
      if (message.type === 'tool.call') {
        void this.#handleToolCall(message, runnerId).catch(error => console.error('Library: tool.call failed', error))
        return
      }
      // In order, so a turn's last events are stored before it ends
      this.#queue = this.#queue.then(() => this.#handle(message, runnerId)).catch(error => console.error(`Library: ${message.type} failed`, error))
    },
    status: (status) => {
      this.#status = status
      if (!this.#running && this.#available().length > 0) this.#handlers?.available?.()
    }
  }

  #reconcile(runnerId: string, activeRuns: ActiveRun[], connected: boolean): void {
    const running = this.#running
    // A turn this runner runs that Library doesn't know (it restarted): stop it
    for (const run of activeRuns) {
      if (run.runId !== running?.id) this.#send(runnerId, { type: 'agent.stop', turnId: run.runId, reason: 'Library no longer knows this turn' })
    }
    if (!running || running.runnerId !== runnerId) return
    if (activeRuns.some(run => run.runId === running.id)) {
      running.lastSeenAt = this.#now().getTime()
      return
    }
    if (connected || this.#now().getTime() - running.startedAt > LOST_AFTER_MS) void this.#end(running.id, null, 'The runner lost the turn')
  }

  #finishJob(message: Extract<AgentRunnerMessage, { type: 'job.result' }>, runnerId: string): void {
    const job = this.#jobs.get(message.jobId)
    if (!job || job.runnerId !== runnerId) return
    clearTimeout(job.timer)
    this.#jobs.delete(message.jobId)
    if (!message.ok) job.reject(new Error(message.error))
    else if (message.result.kind === 'github') job.resolve(message.result.data)
    else job.reject(new Error(`Expected a GitHub read, got a ${message.result.kind} result`))
  }

  async #handleToolCall(message: Extract<AgentRunnerMessage, { type: 'tool.call' }>, runnerId: string): Promise<void> {
    const running = this.#running
    const live = running && running.id === message.turnId && running.epoch === message.epoch && running.runnerId === runnerId
    let reply: AgentAppMessage
    if (!live) {
      reply = { type: 'tool.result', callId: message.callId, ok: false, error: 'This turn is over. Stop working.' }
    } else {
      running.lastSeenAt = this.#now().getTime()
      try {
        const result = await this.#handlers!.toolCall(message.turnId, message.tool, message.input)
        reply = { type: 'tool.result', callId: message.callId, ok: true, result }
      } catch (error) {
        reply = { type: 'tool.result', callId: message.callId, ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    this.#send(runnerId, reply)
  }

  async #handle(message: Exclude<AgentRunnerMessage, { type: 'job.result' | 'tool.call' }>, runnerId: string): Promise<void> {
    const running = this.#running
    const live = running && running.id === message.turnId && running.epoch === message.epoch && running.runnerId === runnerId
    if (!live) return
    running.lastSeenAt = this.#now().getTime()
    switch (message.type) {
      case 'agent.started':
        await this.#db.update(turns).set({ agentSessionId: message.agentSessionId }).where(eq(turns.id, message.turnId))
        return
      case 'agent.events':
        if (!message.events.length) return
        await this.#db.update(turns)
          .set({ events: sql`case when jsonb_array_length(${turns.events}) < ${MAX_EVENTS} then ${turns.events} || ${JSON.stringify(message.events)}::jsonb else ${turns.events} end` })
          .where(eq(turns.id, message.turnId))
        return
      case 'agent.ended':
        await this.#end(message.turnId, message.exit, exitError(message.exit))
    }
  }

  async #end(turnId: string, exit: AgentExit | null, error: string | null): Promise<void> {
    if (this.#running?.id !== turnId) return
    this.#running = null
    this.#inUse()
    const [row] = await this.#db.select({ events: turns.events }).from(turns).where(eq(turns.id, turnId))
    await this.#db.update(turns).set({ state: 'ended', exit: exit as Record<string, unknown> | null, error, summary: lastMessage(row?.events ?? []), endedAt: this.#now() }).where(eq(turns.id, turnId))
    this.#handlers?.ended(turnId)
  }

  #inUse(): void {
    this.#session?.setInUse(new Map(this.#running ? [[this.#running.runnerId, 1]] : []))
  }

  #send(runnerId: string, message: AgentAppMessage): boolean {
    try {
      if (message.type === 'agent.start' && this.#status.runners.some(r => r.id === runnerId && r.paused)) return false
      return this.#session?.send(runnerId, message) ?? false
    } catch {
      return false
    }
  }
}
