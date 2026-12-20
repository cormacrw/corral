import { REINS_APP } from '@corral/contracts/app-links'
import { ApiFailure, HIDDEN_TRANSCRIPT_TOOLS, type RunEvent } from '@corral/contracts'
import { errorText, leaseExpiry } from '@corral/core'
import { schema, type Database, type Executor, type TurnRow } from '@corral/db'
import { emptyStatus, RunnerOffline, STABLE_PROTOCOL_VERSION, type ActiveRun, type AppPeer, type AppSession, type RunnerInfo, type RunnerStatus, type StableHub } from '@corral/stable'
import { agentRunnerMessageSchema, type AgentAppMessage, type AgentExit, type AgentRunnerMessage, type AgentStart, type AppToolSpec } from '@corral/stable-protocol/agent'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { protocolMessageType } from '@corral/stable-protocol/protocol'
import { and, asc, count, desc, eq, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { agentHeld, ensureAgent, holdUntil } from './agent.ts'
import type { ReinsEvents } from './events.ts'
import { systemPrompt } from './prompts.ts'

// Reins on the Stable network (D34, D36): its agent turns, placed on runners
// taking role `pm` through the runner's agent capability (@corral/stable/agent),
// and the `ask` jobs that title conversations. Like Factory's RunnerHub it
// either attaches to a hub in this process (embedded in Factory's server) or
// links to the standalone Stable service.

// Runners keep CORRAL_RUNNER_ROLES; Juno's turns go where `pm` is taken
export const REINS_RUNNER_ROLE = 'pm'
export const TURN_TIMEOUT_SECONDS = 20 * 60
const ASK_TIMEOUT_MS = 60_000
// How long a usage limit with no known reset holds the agent (D3)
const RATE_LIMIT_BACKOFF_MS = 60 * 60_000
// Cap stored events per turn so JSONB TOAST rewrites stay bounded
const MAX_EVENTS = 4000

const { conversations, projects, turns } = schema

type TurnTraffic = Extract<AgentRunnerMessage, { type: 'agent.started' | 'agent.events' | 'agent.ended' }>

// How a turn went, for the conversation: the agent's last words, or why it
// has none. `stopped` when it was cut off rather than finished; `human` when
// a person stopped it, whose conversation says nothing more about it.
export interface TurnOutcome {
  reply: string | null
  error: string | null
  stopped: boolean
  human: boolean
}

export interface TurnHandlers {
  started(turn: TurnRow, agentSessionId: string | null): Promise<void>
  ended(turn: TurnRow, outcome: TurnOutcome): Promise<void>
  // A tool call from the turn's agent; throws to answer with an error
  toolCall(turn: TurnRow, tool: string, input: unknown): Promise<unknown>
  // Every tool the turn is offered (D35)
  toolSpecs(): Promise<AppToolSpec[]>
}

interface TurnsDeps {
  db: Database
  events: ReinsEvents
  now(): Date
  // CORRAL_PM_WARM_SECONDS: how long a conversation's CLI process outlives its turn
  warmSeconds: number
}

// The agent's reply is what it said last
export function lastReply(events: readonly RunEvent[]): string | null {
  return events.filter((e): e is Extract<RunEvent, { type: 'message' }> => e.type === 'message').at(-1)?.text ?? null
}

function exitError(exit: AgentExit): string | null {
  switch (exit.kind) {
    case 'exited': return exit.code === 0 ? null : `The agent exited with code ${exit.code}`
    case 'stopped': return 'The turn was stopped'
    case 'runner_shutdown': return 'The runner shut down (container stop or redeploy) and stopped the agent'
    case 'timed_out': return 'The turn hit its time limit'
    case 'signalled': return `The agent was killed by ${exit.signal}, which came from outside Corral`
    case 'rate_limited': return null
    case 'error': return exit.message
  }
}

export class Turns {
  #d: TurnsDeps
  #handlers: TurnHandlers | null = null
  #session: AppSession | null = null
  #status: RunnerStatus = emptyStatus(STABLE_PROTOCOL_VERSION)
  // Runners whose hello Reins has reconciled, and so may take its turns
  #reconciled = new Set<string>()
  #connectSeq = new Map<string, number>()
  #queues = new Map<string, Promise<void>>()
  #jobs = new Map<string, { resolve: (text: string) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, runnerId: string }>()
  #dispatching: Promise<void> = Promise.resolve()
  #handledWaiters: { turnId: string, type: TurnTraffic['type'], done: () => void }[] = []

  constructor(deps: TurnsDeps) {
    this.#d = deps
  }

  setHandlers(handlers: TurnHandlers): void {
    this.#handlers = handlers
  }

  // Attaches to a hub in this process
  embed(hub: Pick<StableHub, 'attach'>): this {
    this.#session?.detach()
    this.#session = hub.attach(REINS_APP, AGENT_CONTRACT, this.peer)
    return this
  }

  // Attaches through a link to the standalone service (StableAppClient)
  link(session: AppSession): this {
    this.#session?.detach()
    this.#session = session
    return this
  }

  detach(): void {
    this.#session?.detach()
    this.#session = null
    this.#reconciled.clear()
    for (const [jobId, pending] of this.#jobs) {
      clearTimeout(pending.timer)
      pending.reject(new RunnerOffline())
      this.#jobs.delete(jobId)
    }
  }

  // ── what Stable tells Reins ────────────────────────────────────────────

  readonly peer: AppPeer = {
    runnerConnected: (runnerId, activeRuns) => this.#runnerConnected(runnerId, activeRuns),
    runnerHeartbeat: (runnerId, activeRuns) => this.#heartbeat(runnerId, activeRuns),
    runnerDisconnected: (runnerId) => {
      this.#connectSeq.set(runnerId, (this.#connectSeq.get(runnerId) ?? 0) + 1)
      this.#reconciled.delete(runnerId)
      this.#rejectJobs(runnerId)
    },
    message: (runnerId, raw) => {
      const parsed = agentRunnerMessageSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn(`Agent protocol error (runner → reins, ${protocolMessageType(raw)}): ${parsed.error.message}`)
        return
      }
      void this.#handle(parsed.data, runnerId).catch(error => console.error(`Agent message ${parsed.data.type} failed`, error))
    },
    status: (status) => {
      this.#status = status
      this.#availabilityChanged()
    }
  }

  #availabilityChanged(): void {
    void this.dispatch().catch(error => console.error('Starting turns failed', error))
  }

  // ── runners ────────────────────────────────────────────────────────────

  isOnline(runnerId: string | null): boolean {
    return !!runnerId && this.#reconciled.has(runnerId) && !!this.#status.runners.find(r => r.id === runnerId)?.online
  }

  // Runners that can take a turn now: online, current for Reins, not draining,
  // and taking `pm` with the runtime when one is given
  available(runtime?: string): RunnerInfo[] {
    return this.#status.runners
      .filter(r => this.isOnline(r.id) && !r.paused && !r.draining && !r.toolContractReason && r.roles.includes(REINS_RUNNER_ROLE) && (!runtime || r.runtimes.includes(runtime)))
      .sort((a, b) => a.connectedAt.localeCompare(b.connectedAt))
  }

  // Whether a turn on `runtime` could be placed at all
  online(runtime?: string): boolean {
    return this.available(runtime).length > 0
  }

  // Whether any runner is connected (with the runtime when given), whatever its
  // role or slot/drain state: a turn then waits as `queued` until a pm runner can take it (D9)
  reachable(runtime?: string): boolean {
    return this.#status.runners.some(r => this.isOnline(r.id) && (!runtime || r.runtimes.includes(runtime)))
  }

  #name(runnerId: string | null): string | null {
    return runnerId ? this.#status.runners.find(r => r.id === runnerId)?.name ?? null : null
  }

  // A socket that fails to write is a message not sent: one bad send must
  // not strand the turns placed with it
  #send(runnerId: string, message: AgentAppMessage): boolean {
    try {
      if (message.type === 'agent.start' && this.#status.runners.some(r => r.id === runnerId && r.paused)) return false
      return this.#session?.send(runnerId, message) ?? false
    } catch (error) {
      console.error(`Sending ${message.type} to runner ${runnerId} failed`, error)
      return false
    }
  }

  // Reins' live turns per runner, so other apps see the slots taken
  async #reportInUse(): Promise<void> {
    const rows = await this.#d.db.select({ runnerId: turns.runnerId, n: count() }).from(turns)
      .where(and(eq(turns.state, 'running'), isNotNull(turns.runnerId))).groupBy(turns.runnerId)
    this.#session?.setInUse(new Map(rows.map(r => [r.runnerId!, r.n])))
  }

  // ── turns ──────────────────────────────────────────────────────────────

  // A turn for the conversation, held as `queued` with its prompts until a
  // runner can take it; then sent. In the caller's transaction, which must
  // start them once it commits.
  async queueIn(tx: Executor, conversationId: string, turn: { runtime: string, model: string | null, prompt: string, fallbackPrompt: string | null }): Promise<TurnRow> {
    const [created] = await tx.insert(turns).values({ conversationId, runtime: turn.runtime, model: turn.model, prompt: turn.prompt, fallbackPrompt: turn.fallbackPrompt }).returning()
    return created!
  }

  async live(conversationId: string): Promise<TurnRow | null> {
    const [row] = await this.#d.db.select().from(turns).where(and(eq(turns.conversationId, conversationId), ne(turns.state, 'ended'))).limit(1)
    return row ?? null
  }

  async find(turnId: string): Promise<TurnRow | null> {
    const [row] = await this.#d.db.select().from(turns).where(eq(turns.id, turnId))
    return row ?? null
  }

  // Keep tool inputs and outputs in the lazy transcript. Only the initial
  // uninterrupted sequence of system lines belongs in the conversation.
  async summaries(conversationId: string) {
    const hidden = sql.join(HIDDEN_TRANSCRIPT_TOOLS.map(tool => sql`${tool}`), sql`, `)
    const rows = await this.#d.db.select({
      id: turns.id,
      steps: sql<number>`(select count(*)::int from jsonb_array_elements(${turns.events}) as e where e->>'type' = 'tool_call' and e->>'tool' not in (${hidden}))`,
      setup: sql<string[]>`array(
        select line from (
          select e->>'text' as line, pos, bool_and(e->>'type' = 'system') over (order by pos) as is_setup
          from jsonb_array_elements(${turns.events}) with ordinality as events(e, pos)
        ) lines where is_setup order by pos
      )`
    }).from(turns).where(and(eq(turns.conversationId, conversationId), eq(turns.state, 'ended')))
    return {
      turnSteps: Object.fromEntries(rows.map(row => [row.id, row.steps])),
      turnSetup: Object.fromEntries(rows.map(row => [row.id, row.setup]))
    }
  }

  // The turn's transcript so far
  async transcript(turnId: string): Promise<RunEvent[]> {
    const turn = await this.find(turnId)
    if (!turn) throw new ApiFailure(404, { code: 'not_found' })
    return turn.events as RunEvent[]
  }

  // Sends every waiting turn a runner can take, oldest first. One at a time,
  // so two passes never place the same turn.
  dispatch(): Promise<void> {
    const next = this.#dispatching.then(() => this.#dispatch())
    this.#dispatching = next.catch(() => {})
    return next
  }

  async #dispatch(): Promise<void> {
    const { db } = this.#d
    if (!this.#session) return
    const now = this.#d.now()
    if (agentHeld(await ensureAgent(db), now)) return
    const fit = this.available()
    if (!fit.length) return
    // Fast-path: avoid fetching remote tool catalogues when no turn is waiting
    const [anyQueued] = await db.select({ id: turns.id }).from(turns).where(eq(turns.state, 'queued')).limit(1)
    if (!anyQueued) return
    const tools = await this.#handlers?.toolSpecs() ?? []
    const leaseExpiresAt = leaseExpiry(now)
    const due = await db.transaction(async (tx) => {
      const waiting = await tx.select({ turn: turns, conversation: conversations }).from(turns)
        .innerJoin(conversations, eq(conversations.id, turns.conversationId))
        .where(eq(turns.state, 'queued')).orderBy(asc(turns.createdAt)).for('update', { of: turns })
      if (!waiting.length) return []
      const conversationIds = [...new Set(waiting.map(w => w.conversation.id))]
      const projectIds = [...new Set(waiting.map(w => w.conversation.projectId).filter((id): id is string => id !== null))]
      const [busyRows, previousRows, projectRows] = await Promise.all([
        tx.select({ runnerId: turns.runnerId, n: count() }).from(turns)
          .where(and(eq(turns.state, 'running'), isNotNull(turns.runnerId))).groupBy(turns.runnerId),
        tx.selectDistinctOn([turns.conversationId], { conversationId: turns.conversationId, runnerId: turns.runnerId })
          .from(turns)
          .where(and(inArray(turns.conversationId, conversationIds), isNotNull(turns.runnerId)))
          .orderBy(turns.conversationId, desc(turns.createdAt), desc(turns.id)),
        projectIds.length ? tx.select().from(projects).where(inArray(projects.id, projectIds)) : Promise.resolve([])
      ])
      const busy = new Map(busyRows.map(r => [r.runnerId!, r.n]))
      const previousByConversation = new Map(previousRows.map(r => [r.conversationId, r.runnerId]))
      const projectById = new Map(projectRows.map(p => [p.id, p]))
      const free = (runner: RunnerInfo) => runner.slots - (runner.slotsInUseElsewhere ?? 0) - (busy.get(runner.id) ?? 0)
      const picked: { turn: TurnRow, start: AgentStart, runnerId: string, note: string | null }[] = []
      for (const { turn, conversation } of waiting) {
        const runners = fit.filter(r => r.runtimes.includes(turn.runtime))
        // A conversation stays on the runner of its earlier turns while it's
        // online: its warm process and session files are there
        const previousRunnerId = previousByConversation.get(conversation.id) ?? null
        const sticky = previousRunnerId ? runners.find(r => r.id === previousRunnerId) : undefined
        const runner = sticky
          ? (free(sticky) > 0 ? sticky : undefined)
          : runners.filter(r => free(r) > 0).sort((a, b) => free(b) - free(a))[0]
        // No runner free: the turn keeps its prompts and waits
        if (!runner) continue
        busy.set(runner.id, (busy.get(runner.id) ?? 0) + 1)
        let prompt = turn.prompt ?? ''
        let resume = conversation.agentSessionId
        let note: string | null = null
        if (previousRunnerId && previousRunnerId !== runner.id && resume) {
          // Its runner is gone: cold-start a fresh session from the saved conversation
          prompt = turn.fallbackPrompt ?? prompt
          resume = null
          note = `This conversation's earlier turns ran on ${this.#name(previousRunnerId) ? `runner ${this.#name(previousRunnerId)}` : 'a runner Reins no longer knows'}, which is offline: starting a fresh session on runner ${runner.name} from the saved conversation`
        }
        const project = conversation.projectId ? projectById.get(conversation.projectId) ?? null : null
        const [placed] = await tx.update(turns).set({ state: 'running', runnerId: runner.id, runnerName: runner.name, leaseExpiresAt, prompt: null, fallbackPrompt: null })
          .where(eq(turns.id, turn.id)).returning()
        picked.push({
          turn: placed!,
          runnerId: runner.id,
          note,
          start: {
            type: 'agent.start',
            turnId: turn.id,
            epoch: turn.epoch,
            runtime: turn.runtime,
            model: turn.model,
            prompt,
            fallbackPrompt: resume ? turn.fallbackPrompt : null,
            systemPrompt: systemPrompt({ tools, global: !project, timeoutSeconds: TURN_TIMEOUT_SECONDS }),
            resumeSessionId: resume,
            // The key also names the turn's folders, so a resumed session
            // finds the working directory it started in
            warm: { key: conversation.id, idleSeconds: this.#d.warmSeconds },
            // A project's conversation reads its default branch, read-only (D9)
            workspace: project ? { kind: 'checkout', repository: project.repository, ref: project.defaultBranch } : { kind: 'scratch' },
            tools,
            timeoutSeconds: TURN_TIMEOUT_SECONDS
          }
        })
      }
      return picked
    })
    for (const { turn, start, runnerId, note } of due) {
      try {
        if (note) await this.#appendEvents(turn.id, [{ type: 'system', text: note }])
        // Its prompts are gone from the row, so a turn that can't be sent ends here
        if (!this.#send(runnerId, start)) await this.#end(turn, { kind: 'error', message: 'The runner could not be reached' }, { error: 'The turn couldn\'t start: its runner could not be reached', stopped: true })
      } catch (error) {
        console.error(`Starting turn ${turn.id} failed`, error)
      }
    }
    if (due.length) await this.#reportInUse()
  }

  // Ends a live turn now: a human's Stop or a closed conversation. The
  // runner is told to stop; what it says afterwards is ignored. False when
  // the turn wasn't live.
  async stop(turnId: string, reason: string, { human = false } = {}): Promise<boolean> {
    const turn = await this.find(turnId)
    if (!turn || turn.state === 'ended') return false
    const ended = await this.#end(turn, { kind: 'stopped', reason }, { error: 'The turn was stopped', stopped: true, human })
    if (ended && turn.runnerId) this.#send(turn.runnerId, { type: 'agent.stop', turnId, reason })
    return ended
  }

  // Ends the turn once, whoever gets there first; then the conversation hears
  // how it went. False when it had already ended.
  async #end(turn: TurnRow, exit: AgentExit | { kind: 'lost', reason: string }, outcome: { error: string | null, stopped: boolean, human?: boolean }, extra: Partial<Pick<TurnRow, 'timings'>> = {}): Promise<boolean> {
    const now = this.#d.now()
    const [ended] = await this.#d.db.update(turns).set({ state: 'ended', exit, error: outcome.error, endedAt: now, leaseExpiresAt: null, prompt: null, fallbackPrompt: null, ...extra })
      .where(and(eq(turns.id, turn.id), ne(turns.state, 'ended'))).returning()
    if (!ended) return false
    await this.#reportInUse().catch(error => console.error('Reporting Reins slot usage failed', error))
    await this.#handlers?.ended(ended, { reply: lastReply(ended.events as RunEvent[]), error: outcome.error, stopped: outcome.stopped, human: outcome.human ?? false })
    // Its slot is free for the next one
    void this.dispatch().catch(error => console.error('Starting turns failed', error))
    return true
  }

  async #appendEvents(turnId: string, events: RunEvent[]): Promise<void> {
    if (!events.length) return
    const appended = await this.#d.db.transaction(async (tx) => {
      const [row] = await tx.select({ length: sql<number>`jsonb_array_length(${turns.events})` }).from(turns).where(eq(turns.id, turnId)).for('update')
      if (!row) return null
      const length = Number(row.length)
      const usage = events.filter((e): e is Extract<RunEvent, { type: 'usage' }> => e.type === 'usage').at(-1)
      const room = Math.max(0, MAX_EVENTS - length)
      const stored = room >= events.length ? events : events.slice(0, room)
      await tx.update(turns).set({
        ...(stored.length > 0 && { events: sql`${turns.events} || ${JSON.stringify(stored)}::jsonb` }),
        ...(usage && { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cacheReadTokens, cacheWriteTokens: usage.cacheWriteTokens ?? null } })
      }).where(eq(turns.id, turnId))
      return stored.length > 0 ? { offset: length, stored } : null
    })
    // Only what was stored, so the live view matches a reload
    if (appended) this.#d.events.publish({ type: 'run.events', runId: turnId, offset: appended.offset, events: appended.stored })
  }

  // ── what runners say ───────────────────────────────────────────────────

  // A turn this runner holds at this epoch, still live
  async #fenced(turnId: string, epoch: number, runnerId: string): Promise<TurnRow | null> {
    const turn = await this.find(turnId)
    return turn && turn.state === 'running' && turn.epoch === epoch && turn.runnerId === runnerId ? turn : null
  }

  async #handle(message: AgentRunnerMessage, runnerId: string): Promise<void> {
    switch (message.type) {
      case 'job.result': {
        const pending = this.#jobs.get(message.jobId)
        if (!pending || pending.runnerId !== runnerId) return
        clearTimeout(pending.timer)
        this.#jobs.delete(message.jobId)
        if (message.ok && message.result.kind === 'ask') pending.resolve(message.result.text)
        else if (message.ok) pending.reject(new Error(`Expected an answer, got a ${message.result.kind} result`))
        else pending.reject(new Error(message.error))
        return
      }
      case 'tool.call': {
        const turn = await this.#fenced(message.turnId, message.epoch, runnerId)
        let reply: AgentAppMessage
        try {
          if (!turn || !this.#handlers) throw new Error('This turn is over. Stop working.')
          reply = { type: 'tool.result', callId: message.callId, ok: true, result: await this.#handlers.toolCall(turn, message.tool, message.input) }
        } catch (error) {
          reply = { type: 'tool.result', callId: message.callId, ok: false, error: errorText(error) }
        }
        this.#send(runnerId, reply)
        return
      }
      default: {
        // A turn's traffic is handled in order, so its last events are saved
        // before agent.ended reads them
        const previous = this.#queues.get(message.turnId) ?? Promise.resolve()
        const next = previous.then(() => this.#traffic(message, runnerId)).catch(error => console.error(`Agent message ${message.type} failed`, error))
        this.#queues.set(message.turnId, next)
        await next
        const waiter = this.#handledWaiters.findIndex(w => w.turnId === message.turnId && w.type === message.type)
        if (waiter >= 0) this.#handledWaiters.splice(waiter, 1)[0]!.done()
        if (this.#queues.get(message.turnId) === next) this.#queues.delete(message.turnId)
      }
    }
  }

  async #traffic(message: TurnTraffic, runnerId: string): Promise<void> {
    const { db } = this.#d
    if (message.type === 'agent.events') {
      const turn = await this.find(message.turnId)
      // Lines from a stopped turn's last moments still belong to it
      if (turn && turn.epoch === message.epoch && turn.runnerId === runnerId) await this.#appendEvents(turn.id, message.events)
      return
    }
    if (message.type === 'agent.started') {
      const live = await this.#fenced(message.turnId, message.epoch, runnerId)
      // Sent while the socket was down, for a turn Reins took as lost: it did
      // start, and the conversation resumes its session next time
      const lost = live ? null : await this.find(message.turnId)
      const turn = live ?? (lost && lost.epoch === message.epoch && lost.runnerId === runnerId && (lost.exit as { kind?: string } | null)?.kind === 'lost' ? lost : null)
      if (!turn) return
      const [started] = await db.update(turns).set({ startedAt: turn.startedAt ?? this.#d.now(), agentSessionId: message.agentSessionId }).where(eq(turns.id, turn.id)).returning()
      await this.#handlers?.started(started!, message.agentSessionId)
      return
    }
    // agent.ended
    const turn = await this.find(message.turnId)
    if (!turn || turn.epoch !== message.epoch || turn.runnerId !== runnerId) return
    const timings = message.timings ? { timings: message.timings as Record<string, unknown> } : {}
    const reply = lastReply(turn.events as RunEvent[])
    if (turn.state === 'ended') {
      if (message.timings) await db.update(turns).set(timings).where(eq(turns.id, turn.id))
      // Reins took it as lost with its runner; what the agent really said stands
      if ((turn.exit as { kind?: string } | null)?.kind === 'lost' && reply) {
        await db.update(turns).set({ exit: message.exit, error: null }).where(eq(turns.id, turn.id))
        await this.#handlers?.ended({ ...turn, exit: message.exit }, { reply, error: null, stopped: false, human: false })
      }
      return
    }
    if (message.agentSessionId && message.agentSessionId !== turn.agentSessionId) {
      await db.update(turns).set({ agentSessionId: message.agentSessionId }).where(eq(turns.id, turn.id))
      await db.update(conversations).set({ agentSessionId: message.agentSessionId }).where(eq(conversations.id, turn.conversationId))
    }
    const exit = message.exit
    let error = exitError(exit)
    if (exit.kind === 'rate_limited') {
      const parsedReset = exit.resetsAt ? Date.parse(exit.resetsAt) : Number.NaN
      const resetsAt = Number.isFinite(parsedReset) ? new Date(parsedReset) : new Date(this.#d.now().getTime() + RATE_LIMIT_BACKOFF_MS)
      await holdUntil(db, resetsAt, this.#d.now())
      error = `${(await ensureAgent(db)).name} hit a usage limit; try again after ${resetsAt.toISOString()}`
    } else if (reply && (exit.kind === 'exited' || exit.kind === 'signalled')) {
      error = null
    }
    // A turn that ends without saying anything still answers the human, with
    // what the runner noted last (e.g. "The agent ended with an error: …")
    if (!reply && !error) {
      error = (turn.events as RunEvent[]).filter((e): e is Extract<RunEvent, { type: 'system' }> => e.type === 'system').at(-1)?.text
        ?? `${(await ensureAgent(db)).name} finished without replying`
    }
    await this.#end(turn, exit, { error, stopped: exit.kind === 'stopped' || exit.kind === 'runner_shutdown' }, timings)
  }

  // ── reconciliation (as Factory's lease-reconcile does for runs) ─────────

  async #runnerConnected(runnerId: string, activeRuns: ActiveRun[]): Promise<void> {
    const seq = (this.#connectSeq.get(runnerId) ?? 0) + 1
    this.#connectSeq.set(runnerId, seq)
    this.#reconciled.delete(runnerId)
    try {
      await this.#reconcile(runnerId, activeRuns)
    } catch (error) {
      console.error('Reins could not reconcile a runner', error)
      return
    }
    if (this.#connectSeq.get(runnerId) !== seq) return
    this.#reconciled.add(runnerId)
    this.#availabilityChanged()
  }

  async #reconcile(runnerId: string, activeRuns: ActiveRun[]): Promise<void> {
    const { db } = this.#d
    const now = this.#d.now()
    const listed = (turn: TurnRow) => activeRuns.some(a => a.runId === turn.id && a.leaseEpoch === turn.epoch)
    const live = await db.select().from(turns).where(and(eq(turns.runnerId, runnerId), eq(turns.state, 'running')))
    const renewIds: string[] = []
    for (const turn of live) {
      if (listed(turn)) {
        renewIds.push(turn.id)
        continue
      }
      // The runner restarted without it. A replayed agent.ended may still
      // bring what the agent said.
      await this.#end(turn, { kind: 'lost', reason: 'The runner restarted and lost this turn' }, { error: 'The runner restarted and lost this turn', stopped: true })
    }
    if (renewIds.length) {
      await db.update(turns).set({ leaseExpiresAt: leaseExpiry(now) }).where(and(inArray(turns.id, renewIds), eq(turns.state, 'running')))
    }
    // Turns the runner has that Reins doesn't recognise must stop
    for (const active of activeRuns) {
      if (!live.some(t => t.id === active.runId && t.epoch === active.leaseEpoch)) this.#send(runnerId, { type: 'agent.stop', turnId: active.runId, reason: 'Reins no longer recognises this turn' })
    }
    await this.#reportInUse()
  }

  async #heartbeat(runnerId: string, activeRuns: ActiveRun[]): Promise<void> {
    const { db } = this.#d
    if (!activeRuns.length) return
    const rows = await db.select().from(turns).where(inArray(turns.id, activeRuns.map(a => a.runId)))
    const byId = new Map(rows.map(t => [t.id, t]))
    const renewIds: string[] = []
    for (const active of activeRuns) {
      const turn = byId.get(active.runId)
      if (turn && turn.state === 'running' && turn.epoch === active.leaseEpoch && turn.runnerId === runnerId) {
        renewIds.push(turn.id)
        continue
      }
      // A stopped turn is listed until its agent has exited
      if (turn?.state === 'ended' && turn.runnerId === runnerId && turn.epoch === active.leaseEpoch && (turn.exit as { kind?: string } | null)?.kind === 'stopped') continue
      this.#send(runnerId, { type: 'agent.stop', turnId: active.runId, reason: 'Reins no longer recognises this turn' })
    }
    if (renewIds.length) {
      await db.update(turns).set({ leaseExpiresAt: leaseExpiry(this.#d.now()) }).where(and(inArray(turns.id, renewIds), eq(turns.state, 'running')))
    }
  }

  // Turns whose runner stopped listing them (e.g. the laptop slept) are lost
  async sweep(): Promise<void> {
    const expired = await this.#d.db.select().from(turns).where(and(eq(turns.state, 'running'), lt(turns.leaseExpiresAt, this.#d.now())))
    for (const turn of expired) {
      const ended = await this.#end(turn, { kind: 'lost', reason: 'Its runner stopped reporting it' }, { error: 'The turn was lost: its runner stopped reporting it', stopped: true })
      // In case it was only slow: whatever it says now is ignored anyway
      if (ended && turn.runnerId) this.#send(turn.runnerId, { type: 'agent.stop', turnId: turn.id, reason: 'Its lease expired: the runner stopped reporting it' })
    }
  }

  // ── jobs ───────────────────────────────────────────────────────────────

  // One call with no tools and no saved session, on a runner with the
  // runtime signed in. Takes no slot.
  ask(prompt: string, runtime: string, model: string | null = null): Promise<string> {
    const runner = this.available(runtime)[0]
    if (!runner) return Promise.reject(new RunnerOffline())
    const jobId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#jobs.delete(jobId)
        reject(new Error('The runner did not answer in time'))
      }, ASK_TIMEOUT_MS)
      timer.unref()
      this.#jobs.set(jobId, { resolve, reject, timer, runnerId: runner.id })
      if (!this.#send(runner.id, { type: 'job.request', jobId, job: { kind: 'ask', runtime, prompt, model, timeoutMs: ASK_TIMEOUT_MS } })) {
        clearTimeout(timer)
        this.#jobs.delete(jobId)
        reject(new RunnerOffline())
      }
    })
  }

  #rejectJobs(runnerId: string): void {
    for (const [jobId, pending] of this.#jobs) {
      if (pending.runnerId !== runnerId) continue
      clearTimeout(pending.timer)
      pending.reject(new RunnerOffline())
      this.#jobs.delete(jobId)
    }
  }

  // Resolves once the turn's next message of this type has been handled; ask
  // before it's sent. For the fake runners in tests and the demo.
  handled(turnId: string, type: TurnTraffic['type'], timeoutMs = 5000): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiter = { turnId, type, done: () => {
        clearTimeout(timer)
        resolve()
      } }
      const timer = setTimeout(() => {
        const index = this.#handledWaiters.indexOf(waiter)
        if (index >= 0) this.#handledWaiters.splice(index, 1)
        reject(new Error(`${type} for ${turnId} was not handled within ${timeoutMs / 1000} s`))
      }, timeoutMs)
      timer.unref()
      this.#handledWaiters.push(waiter)
    })
  }
}
