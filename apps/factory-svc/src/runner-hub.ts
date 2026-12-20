import { errorText } from '@corral/core'
import {
  FACTORY_APP,
  SETUP_JOB_TIMEOUTS,
  runnerMessageSchema,
  protocolMessageType,
  type RunnerInfo,
  type RunnerMessage,
  type RunnerStatus,
  type ServerMessage,
  type SetupJob,
  type SetupJobResult
} from '@corral/contracts'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { emptyStatus, RUNNER_STALE_MS, RunnerOffline, StableHub, STABLE_PROTOCOL_VERSION, type ActiveRun, type AppPeer, type Enrollment, type AppSession, type RunnerSocket, type ToolsEntry } from '@corral/stable'
import { randomUUID } from 'node:crypto'
import { ApiFailure } from './errors.ts'
import type { EventBus } from './events.ts'

type ActiveRuns = ActiveRun[]
type RunMessageType = 'run.started' | 'run.events' | 'run.ended'

// What the orchestrator does with run traffic. Set once at startup.
export interface RunnerHandlers {
  onConnected(activeRuns: ActiveRuns, runnerId: string): Promise<void>
  onReady(): void
  onHeartbeat(activeRuns: ActiveRuns, runnerId: string, sentAt?: number): Promise<void>
  onRunMessage(message: Extract<RunnerMessage, { type: RunMessageType }>, runnerId: string): Promise<void>
  // Returns the tool result, or throws to send an error back to the agent
  onToolCall(message: Extract<RunnerMessage, { type: 'tool.call' }>, runnerId: string): Promise<unknown>
}

// A setup job lost with its connection, as opposed to one that failed
export class RunnerDisconnected extends Error {
  constructor() {
    super('Runner disconnected')
  }
}

export { RUNNER_STALE_MS }

// Factory on the Stable network (D34). Stable owns every runner connection,
// drain and update; this is Factory's view of them: which ones can take its
// work, its setup jobs and their answers, and its runs' traffic in order.
// The session is either an in-process hub (tests, the demo, one-box
// development) or a link to the standalone Stable service.
export class RunnerHub {
  #session: AppSession | null = null
  // Where Factory's agent tools are, said again on every attach (D37)
  #tools: ToolsEntry | null = null
  #embedded: { hub: StableHub, enrollment: Enrollment | null } | null = null
  #status = emptyStatus(STABLE_PROTOCOL_VERSION) as RunnerStatus
  #pending = new Map<string, { resolve: (r: SetupJobResult) => void, reject: (e: Error) => void, timer: NodeJS.Timeout, runnerId: string }>()
  #cliCache = new Map<string, { result?: Extract<SetupJobResult, { kind: 'detect_clis' }>, detecting?: Promise<Extract<SetupJobResult, { kind: 'detect_clis' }>> }>()
  #handlers: RunnerHandlers | null = null
  #events: EventBus
  // Runners whose hello this server has reconciled, and so may take work
  #reconciled = new Set<string>()
  // Monotonic sequence per runner so a disconnect/reconnect during async
  // reconciliation never marks a disconnected runner as reconciled
  #connectSeq = new Map<string, number>()
  #availability = ''
  // Run messages are handled in order per run, so the last events batch is
  // on disk before run.ended reads the transcript. Tool calls and job
  // results stay unqueued: a tool call may wait on a job over this socket.
  #queues = new Map<string, Promise<void>>()
  #handledWaiters: { runId: string, type: RunMessageType, done: () => void }[] = []

  readonly commit: string

  // Stable runs in this process until the hub is linked to the service
  constructor(events: EventBus, commit = 'development') {
    this.commit = commit
    this.#events = events
    this.embed(new StableHub({ commit }))
  }

  // Attaches to a hub in this process
  embed(hub: StableHub, enrollment: Enrollment | null = null): this {
    this.#rejectAllJobs()
    this.#session?.detach()
    this.#embedded = { hub, enrollment }
    this.#session = hub.attach(FACTORY_APP, AGENT_TOOL_CONTRACT, this.peer)
    if (this.#tools) this.#session.registerTools(this.#tools)
    return this
  }

  // Attaches through a link to the standalone service (StableAppClient)
  link(session: AppSession): this {
    this.#rejectAllJobs()
    this.#session?.detach()
    this.#embedded = null
    this.#session = session
    if (this.#tools) this.#session.registerTools(this.#tools)
    return this
  }

  get embedded(): { hub: StableHub, enrollment: Enrollment | null } | null {
    return this.#embedded
  }

  setHandlers(handlers: RunnerHandlers): void {
    this.#handlers = handlers
  }

  status(): RunnerStatus {
    return this.#status
  }

  name(runnerId: string | null): string | null {
    return runnerId ? this.#status.runners.find(r => r.id === runnerId)?.name ?? null : null
  }

  // Registers where other apps reach Factory's agent tools (D37)
  registerTools(tools: ToolsEntry): void {
    this.#tools = tools
    this.#session?.registerTools(tools)
  }

  // The orchestrator's count of active runs per runner, after a run changes
  setInUse(counts: Map<string, number>): void {
    this.#session?.setInUse(counts)
  }

  get online(): boolean {
    return !!this.pick()
  }

  // ── what Stable tells Factory ──────────────────────────────────────────

  readonly peer: AppPeer = {
    runnerConnected: (runnerId, activeRuns) => this.#runnerConnected(runnerId, activeRuns),
    runnerHeartbeat: (runnerId, activeRuns, sentAt) => this.#handlers?.onHeartbeat(activeRuns, runnerId, sentAt),
    runnerDisconnected: runnerId => this.#runnerDisconnected(runnerId),
    message: (runnerId, raw) => this.#message(runnerId, raw),
    status: (stable) => {
      // Factory's runners take only Factory's roles (RunnerStatus in contracts)
      const status = stable as RunnerStatus
      this.#status = status
      this.#events.publish({ type: 'runner.status', status })
      this.#availabilityChanged()
    }
  }

  async #runnerConnected(runnerId: string, activeRuns: ActiveRuns): Promise<void> {
    const seq = (this.#connectSeq.get(runnerId) ?? 0) + 1
    this.#connectSeq.set(runnerId, seq)
    this.#reconciled.delete(runnerId)
    this.#cliCache.delete(runnerId)
    try {
      await this.#handlers?.onConnected(activeRuns, runnerId)
    } catch (error) {
      console.error('Runner reconciliation failed', error)
    }
    if (this.#connectSeq.get(runnerId) !== seq) return
    this.#reconciled.add(runnerId)
    // Stable may have marked it online already (an app attaching late)
    this.#availabilityChanged()
  }

  #runnerDisconnected(runnerId: string): void {
    this.#connectSeq.set(runnerId, (this.#connectSeq.get(runnerId) ?? 0) + 1)
    this.#reconciled.delete(runnerId)
    this.#cliCache.delete(runnerId)
    this.#rejectJobs(runnerId)
  }

  #message(runnerId: string, raw: unknown): void {
    const parsed = runnerMessageSchema.safeParse(raw)
    if (!parsed.success) {
      console.warn(`Runner protocol error (runner → server, ${protocolMessageType(raw)}): ${parsed.error.message}`)
      return
    }
    // One bad message must not take the connection or the process down
    void this.#handle(parsed.data, runnerId).catch(error => console.error(`Runner message ${parsed.data.type} failed`, error))
  }

  // ── status ─────────────────────────────────────────────────────────────

  // A runner that came online, or one whose capacity or drain changed, may
  // take work it couldn't before
  #availabilityChanged(): void {
    const available = this.available()
    const key = available.map(r => `${r.id}:${r.slots}:${r.roles.join(',')}:${r.runtimes.join(',')}`).join('|')
    if (key === this.#availability) return
    const before = new Set(this.#availability.split('|').map(entry => entry.split(':')[0]))
    this.#availability = key
    for (const runner of available) {
      if (before.has(runner.id)) continue
      void this.detectClis(true, runner.id).catch(error => console.error('Runner CLI detection failed', error))
    }
    this.#handlers?.onReady()
  }

  // ── runners ────────────────────────────────────────────────────────────

  // Detection is cached per connection and shared by requests during setup.
  detectClis(refresh = false, runnerId = this.pick()): Promise<Extract<SetupJobResult, { kind: 'detect_clis' }>> {
    if (!this.isOnline(runnerId) || !runnerId) return Promise.reject(runnerOffline())
    let cache = this.#cliCache.get(runnerId)
    if (!cache) {
      cache = {}
      this.#cliCache.set(runnerId, cache)
    }
    if (!refresh && cache.result) return Promise.resolve(cache.result)
    if (cache.detecting) return cache.detecting
    const entry = cache
    const detecting = this.#request({ kind: 'detect_clis' }, SETUP_JOB_TIMEOUTS.detect_clis.waitMs, runnerId).then((result) => {
      entry.result = result
      return result
    }).finally(() => {
      if (entry.detecting === detecting) delete entry.detecting
    })
    entry.detecting = detecting
    return detecting
  }

  // Resolves once the run's next message of this type has been handled; ask
  // before it's sent. For the fake runners in tests and the demo.
  handled(runId: string, type: RunMessageType, timeoutMs = 5000): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiter = { runId, type, done: () => {
        clearTimeout(timer)
        resolve()
      } }
      const timer = setTimeout(() => {
        const index = this.#handledWaiters.indexOf(waiter)
        if (index >= 0) this.#handledWaiters.splice(index, 1)
        reject(new Error(`${type} for ${runId} was not handled within ${timeoutMs / 1000} s`))
      }, timeoutMs)
      this.#handledWaiters.push(waiter)
    })
  }

  // A runner socket on the embedded hub (tests); the standalone service has its own
  connect(socket: RunnerSocket): ReturnType<StableHub['connect']> {
    if (!this.#embedded) throw new Error('Runners connect to the Stable service')
    return this.#embedded.hub.connect(socket, { kind: 'open' })
  }

  // The standalone service drops silent runners itself
  dropSilent(now = Date.now()): void {
    this.#embedded?.hub.dropSilent(now)
  }

  // Server shutdown: the runner reconnects on its own with backoff
  disconnect(): void {
    this.#embedded?.hub.disconnect()
  }

  // With a runtime, only a runner that has it signed in
  pick(runtime?: string, agentWork = !!runtime): string | null {
    return this.#status.runners.filter(r => this.isOnline(r.id) && (!agentWork || !r.paused) && (!runtime || r.runtimes.includes(runtime)))
      .sort((a, b) => Number(a.draining) - Number(b.draining) || a.connectedAt.localeCompare(b.connectedAt))[0]?.id ?? null
  }

  // Online runners ready for runs and git jobs, longest connected first. A
  // runner whose agent tools differ from the server's is a different build, so
  // it gets neither until it has updated.
  available(): RunnerInfo[] {
    return this.#status.runners.filter(r => this.isOnline(r.id) && !r.paused && !r.draining && !r.toolContractReason)
      .sort((a, b) => a.connectedAt.localeCompare(b.connectedAt))
  }

  // The longest-connected available runner, for integration and rebase jobs
  jobRunner(): string | null {
    return this.available()[0]?.id ?? null
  }

  isOnline(runnerId: string | null): boolean {
    return !!runnerId && this.#reconciled.has(runnerId) && !!this.#status.runners.find(r => r.id === runnerId)?.online
  }

  send(message: ServerMessage, runnerId: string | null): boolean {
    if (!runnerId || !this.#session) return false
    const runner = this.#status.runners.find(r => r.id === runnerId)
    // A paused runner starts nothing new. The push or inspect of an operation
    // it already built is work in flight, so it still goes through.
    if (message.type === 'job.request' && runner?.paused
      && ('prompt' in message.job || message.job.kind === 'integration_prepare' || message.job.kind === 'delivery_rebase_prepare')) return false
    if (message.type === 'run.assign' && (!runner || runner.paused || runner.draining || runner.toolContractReason)) return false
    return this.#session.send(runnerId, message)
  }

  drain(runnerId: string, updateRequested = false): RunnerInfo {
    if (!this.#session) throw runnerOffline()
    try {
      return this.#session.drain(runnerId, updateRequested) as RunnerInfo
    } catch (error) {
      if (error instanceof RunnerOffline) throw runnerOffline()
      throw error
    }
  }

  #rejectJobs(runnerId: string): void {
    for (const [jobId, pending] of this.#pending) {
      if (pending.runnerId !== runnerId) continue
      clearTimeout(pending.timer)
      pending.reject(new RunnerDisconnected())
      this.#pending.delete(jobId)
    }
  }

  #rejectAllJobs(): void {
    for (const [jobId, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.reject(new RunnerDisconnected())
      this.#pending.delete(jobId)
    }
  }

  // Sends a setup job to one runner (with a signed-in CLI for `runtime`, when
  // given) and waits for its result. Throws an API failure when no runner is
  // online, so routes report it plainly.
  request<K extends SetupJob['kind']>(job: Extract<SetupJob, { kind: K }>, timeoutMs: number = SETUP_JOB_TIMEOUTS[job.kind].waitMs, runtime?: string): Promise<Extract<SetupJobResult, { kind: K }>> {
    const runnerId = this.pick(runtime, 'prompt' in job)
    if (!runnerId) return Promise.reject(runnerOffline())
    return this.#request(job, timeoutMs, runnerId)
  }

  // A job for one runner: an integration's candidate only exists where it was built
  requestOn<K extends SetupJob['kind']>(runnerId: string, job: Extract<SetupJob, { kind: K }>, timeoutMs: number = SETUP_JOB_TIMEOUTS[job.kind].waitMs): Promise<Extract<SetupJobResult, { kind: K }>> {
    if (!this.isOnline(runnerId)) return Promise.reject(runnerOffline())
    return this.#request(job, timeoutMs, runnerId)
  }

  // Every online runner removes the checkouts it has; the answers are merged
  async cleanupWorktrees(job: Extract<SetupJob, { kind: 'cleanup_worktrees' }>, timeoutMs: number = SETUP_JOB_TIMEOUTS.cleanup_worktrees.waitMs): Promise<Extract<SetupJobResult, { kind: 'cleanup_worktrees' }>> {
    const ids = this.#status.runners.map(r => r.id).filter(id => this.isOnline(id))
    if (!ids.length) throw runnerOffline()
    const results = await Promise.all(ids.map(id => this.#request(job, timeoutMs, id)))
    return { kind: 'cleanup_worktrees', removed: results.flatMap(r => r.removed), kept: results.flatMap(r => r.kept) }
  }

  // Every online runner sweeps. Each answer settles on its own, so one runner
  // failing doesn't lose what the others removed.
  sweepWorktrees(job: Extract<SetupJob, { kind: 'sweep_worktrees' }>, timeoutMs: number = SETUP_JOB_TIMEOUTS.sweep_worktrees.waitMs): Promise<PromiseSettledResult<Extract<SetupJobResult, { kind: 'sweep_worktrees' }>>[]> {
    const ready = this.#status.runners.filter(r => this.isOnline(r.id) && !r.draining && !r.toolContractReason)
    return Promise.allSettled(ready.map(r => this.#request(job, timeoutMs, r.id)))
  }

  #request<K extends SetupJob['kind']>(job: Extract<SetupJob, { kind: K }>, timeoutMs: number, runnerId: string): Promise<Extract<SetupJobResult, { kind: K }>> {
    const jobId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(jobId)
        reject(new Error(`Runner job ${job.kind} timed out`))
      }, timeoutMs)
      timer.unref()
      this.#pending.set(jobId, { resolve: resolve as (r: SetupJobResult) => void, reject, timer, runnerId })
      if (!this.send({ type: 'job.request', jobId, job }, runnerId)) {
        clearTimeout(timer)
        this.#pending.delete(jobId)
        reject(runnerOffline())
      }
    })
  }

  async #handle(message: RunnerMessage, runnerId: string): Promise<void> {
    switch (message.type) {
      case 'job.result': {
        const pending = this.#pending.get(message.jobId)
        if (!pending || pending.runnerId !== runnerId) return
        clearTimeout(pending.timer)
        this.#pending.delete(message.jobId)
        if (message.ok) pending.resolve(message.result)
        else pending.reject(new Error(message.error))
        return
      }
      case 'run.started':
      case 'run.events':
      case 'run.ended': {
        const previous = this.#queues.get(message.runId) ?? Promise.resolve()
        const next = previous.then(() => this.#handlers?.onRunMessage(message, runnerId)).catch(error => console.error(`Runner message ${message.type} failed`, error))
        this.#queues.set(message.runId, next)
        await next
        const waiter = this.#handledWaiters.findIndex(w => w.runId === message.runId && w.type === message.type)
        if (waiter >= 0) this.#handledWaiters.splice(waiter, 1)[0]!.done()
        // Idle again: a run that never gets its run.ended leaves nothing behind
        if (this.#queues.get(message.runId) === next) this.#queues.delete(message.runId)
        return
      }
      case 'tool.call': {
        if (!this.#handlers) return
        try {
          const result = await this.#handlers.onToolCall(message, runnerId)
          this.send({ type: 'tool.result', callId: message.callId, ok: true, result }, runnerId)
        } catch (error) {
          this.send({ type: 'tool.result', callId: message.callId, ok: false, error: errorText(error) }, runnerId)
        }
        return
      }
      // A run.message the runner couldn't deliver (POST /projects/:slug/runs/:runId/messages).
      // The runner has already noted it in the run's transcript.
      case 'run.message.rejected':
        console.warn(`Run ${message.runId} did not take a message: ${message.error}`)
    }
  }
}

function runnerOffline(): ApiFailure {
  return new ApiFailure(503, { code: 'runner_offline' })
}
