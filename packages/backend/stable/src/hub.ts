import {
  anyHelloSchema,
  RUNNER_HEARTBEAT_MS,
  runnerToStableSchema,
  protocolMessageType,
  STABLE_CLOSE_CODES,
  STABLE_PROTOCOL_VERSION,
  toolContractReason,
  type ActiveRun,
  type AnyHello,
  type RunnerHello,
  type RegisteredTools,
  type RunnerToStable,
  type StableRefusal,
  type StableToRunner,
  type ToolsEntry
} from '@corral/stable-protocol/protocol'
import { summarise, type RunnerCapacity, type RunnerInfo, type RunnerStatus } from '@corral/stable-protocol/status'

export interface RunnerSocket {
  send(data: string): void
  close(code?: number, reason?: string): void
}

// How a runner's socket authenticated, checked again against its hello
export type RunnerAuth =
  | { kind: 'open' }
  | { kind: 'shared' }
  | { kind: 'machine', runnerId: string }
  | { kind: 'join', token: string }

// What Stable calls on an attached app. In-process apps implement it directly;
// a remote app gets the same calls over the /apps socket (client.ts).
export interface AppPeer {
  // A runner said hello. It gets no work from any app until every attached
  // app has reconciled the runs it says it has, and this has resolved.
  runnerConnected(runnerId: string, activeRuns: ActiveRun[]): Promise<void>
  runnerHeartbeat(runnerId: string, activeRuns: ActiveRun[], sentAt: number | undefined): void | Promise<void>
  runnerDisconnected(runnerId: string): void
  // The app's own message from its code on the runner, in the order sent.
  // False when the app can't take it now (its link is closing): Stable holds
  // it for the app's next attach.
  message(runnerId: string, message: unknown): boolean | void
  // Every runner as this app sees it, after anything changed
  status(status: RunnerStatus): void
}

// What an attached app can do
export interface AppSession {
  // False when the runner isn't connected; the message is dropped
  send(runnerId: string, message: unknown): boolean
  // The app's own count of live runs per runner
  setInUse(counts: ReadonlyMap<string, number>): void
  drain(runnerId: string, updateRequested: boolean): RunnerInfo
  status(): RunnerStatus
  // Where this app's agent tools are, for the registry (D37); null: none
  registerTools(tools: ToolsEntry | null): void
  detach(): void
}

// Every attached app's agent tools, as Stable lists them (D37). The hub and
// an app's link to the standalone service both offer it.
export interface ToolRegistry {
  tools(): RegisteredTools[]
  onTools(listener: (apps: RegisteredTools[]) => void): () => void
}

// Issues and checks per-machine credentials (enrollment.ts)
export interface Enroller {
  enroll(token: string, runnerId: string, name: string): string | null
  seen(runnerId: string, name: string): void
  forget(runnerId: string): void
  enrolled(runnerId: string): boolean
  paused(runnerId: string): boolean
  setPaused(runnerId: string, paused: boolean): Promise<void>
}

export class RunnerOffline extends Error {
  readonly code = 'runner_offline'
  constructor() {
    super('The runner is offline')
  }
}

export class RunnerOnline extends Error {
  readonly code = 'runner_online'
  constructor() {
    super('The runner is online')
  }
}

// How long without a heartbeat before Stable treats a runner as gone, even if
// the socket hasn't closed (e.g. a sleeping laptop)
export const RUNNER_STALE_MS = RUNNER_HEARTBEAT_MS * 3

// Messages for an app that isn't attached wait for it, up to this much
const DETACHED_BUFFER_BYTES = 64 * 1024 * 1024
const MAX_DETACHED_APPS = 32

type Status = Omit<RunnerInfo, 'toolContractReason' | 'slotsInUse' | 'slotsInUseElsewhere' | 'apps'>

interface Runner {
  socket: RunnerSocket | null
  // Counts this runner's connections, so a reconciliation for an older one is ignored
  connection: number
  status: Status
  apps: Record<string, { toolContract: string, activeRuns: ActiveRun[] }>
  // What apps sent while they reconciled this connection (a run.stop for a
  // run they don't know), delivered right after the welcome
  held?: { app: string, message: unknown }[]
}

interface App {
  // Null: the app has no code on runners
  toolContract: string | null
  peer: AppPeer
  inUse: ReadonlyMap<string, number>
  tools: ToolsEntry | null
}

// The Stable network's hub (D34): every runner connection, which runners are
// online, draining and current, and the routing of each app's traffic. It
// knows nothing about what apps do with runners.
export class StableHub implements ToolRegistry {
  #runners = new Map<string, Runner>()
  #apps = new Map<string, App>()
  #detached = new Map<string, { bytes: number, messages: { runnerId: string, message: unknown, bytes: number }[] }>()
  #listeners = new Set<(status: RunnerStatus) => void>()
  #toolListeners = new Set<(apps: RegisteredTools[]) => void>()
  #enroller: Enroller | null
  #paused = new Set<string>()
  #connections = 0

  readonly commit: string

  constructor(options: { commit?: string | undefined, enroller?: Enroller | null } = {}) {
    this.commit = options.commit ?? 'development'
    this.#enroller = options.enroller ?? null
  }

  // ── apps ────────────────────────────────────────────────────────────────

  // A second attach under the same name replaces the first
  attach(app: string, toolContract: string | null, peer: AppPeer): AppSession {
    const replaced = this.#apps.get(app)
    const entry: App = { toolContract, peer, inUse: replaced?.inUse ?? new Map(), tools: null }
    this.#apps.set(app, entry)
    if (replaced?.tools) this.#publishTools()
    // What came in while it was away, first: a run's real end must reach the
    // app before reconciliation would call that run interrupted
    const waiting = this.#detached.get(app)
    this.#detached.delete(app)
    for (const { runnerId, message } of waiting?.messages ?? []) {
      try {
        if (peer.message(runnerId, message) === false) this.#hold(app, runnerId, message)
      } catch (error) {
        console.error(`${app} failed on a buffered message from ${runnerId}`, error)
      }
    }
    for (const [id, runner] of this.#runners) {
      if (!runner.socket || !runner.status.online) continue
      void peer.runnerConnected(id, runner.apps[app]?.activeRuns ?? []).catch(error => console.error(`${app} could not reconcile runner ${runner.status.name}`, error))
      // A runner whose code for this app differs waits for its update
      if (toolContractReason(runner.apps[app]?.toolContract, toolContract) && !runner.status.draining) this.#drain(id, runner, false)
    }
    this.#publish()
    const attached = () => this.#apps.get(app) === entry
    return {
      send: (runnerId, message) => attached() && this.#sendApp(app, runnerId, message),
      setInUse: (counts) => {
        if (!attached()) return
        entry.inUse = new Map(counts)
        this.#publish()
      },
      drain: (runnerId, updateRequested) => this.drain(runnerId, updateRequested),
      status: () => this.status(app),
      registerTools: (tools) => {
        if (!attached() || sameTools(entry.tools, tools)) return
        entry.tools = tools
        this.#publishTools()
      },
      detach: () => {
        if (!attached()) return
        this.#apps.delete(app)
        if (entry.tools) this.#publishTools()
        this.#publish()
      }
    }
  }

  // ── the tool registry (D37) ───────────────────────────────────────────

  tools(): RegisteredTools[] {
    return [...this.#apps].flatMap(([app, entry]) => entry.tools ? [{ app, ...entry.tools }] : [])
  }

  onTools(listener: (apps: RegisteredTools[]) => void): () => void {
    this.#toolListeners.add(listener)
    return () => this.#toolListeners.delete(listener)
  }

  #publishTools(): void {
    const apps = this.tools()
    for (const listener of this.#toolListeners) listener(apps)
  }

  // ── status ──────────────────────────────────────────────────────────────

  // Without an app: every app's view combined, as Stable's own UI shows it
  status(app?: string): RunnerStatus {
    const runners = [...this.#runners.entries()].map(([id, r]) => this.#info(id, r, app))
    return summarise(runners, STABLE_PROTOCOL_VERSION)
  }

  #info(id: string, runner: Runner, app: string | undefined): RunnerInfo {
    // Attached apps own their counts. During an app restart keep reserving
    // the slots its runner still reports, until reconciliation takes over.
    const counts = new Map(Object.entries(runner.apps).map(([name, entry]) => [name, entry.activeRuns.length]))
    for (const [name, entry] of this.#apps) {
      if (counts.has(name) || entry.inUse.has(id)) counts.set(name, entry.inUse.get(id) ?? 0)
    }
    const slotsInUseByApp = Object.fromEntries(counts)
    const total = Object.values(slotsInUseByApp).reduce((sum, count) => sum + count, 0)
    const own = app ? counts.get(app) ?? 0 : total
    const reasons = (app ? [app] : [...this.#apps.keys()])
      .flatMap((name) => {
        const entry = this.#apps.get(name)
        const reason = entry && runner.status.online ? toolContractReason(runner.apps[name]?.toolContract, entry.toolContract) : null
        return reason ? [reason] : []
      })
    return {
      ...runner.status,
      slotsInUseByApp,
      paused: this.#enroller?.paused(id) ?? this.#paused.has(id),
      enrolled: this.#enroller?.enrolled(id) ?? false,
      apps: Object.keys(runner.apps),
      toolContractReason: reasons[0] ?? null,
      slotsInUse: total,
      slotsInUseElsewhere: total - own
    }
  }

  onStatus(listener: (status: RunnerStatus) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #publish(): void {
    for (const [name, app] of this.#apps) {
      try {
        app.peer.status(this.status(name))
      } catch (error) {
        console.error(`${name} failed on status update`, error)
      }
    }
    if (this.#listeners.size) {
      const status = this.status()
      for (const listener of this.#listeners) {
        try {
          listener(status)
        } catch (error) {
          console.error('Status listener failed', error)
        }
      }
    }
  }

  // ── runners ─────────────────────────────────────────────────────────────

  // Called by the WebSocket route for each new connection
  connect(socket: RunnerSocket, auth: RunnerAuth) {
    let runnerId: string | null = null
    // Frames after hello wait for its reconciliation, so none overtake it;
    // after that they're handled concurrently, so a slow app's heartbeat
    // handling doesn't hold up a run's tool calls
    let helloDone: Promise<void> | null = null
    const processMessage = async (raw: string) => {
      let decoded: unknown
      try {
        decoded = JSON.parse(raw)
      } catch {
        console.warn('Runner protocol error (runner → Stable, <invalid JSON>): Invalid JSON syntax')
        return
      }
      const anyHello = anyHelloSchema.safeParse(decoded)
      if (anyHello.success && anyHello.data.protocol !== STABLE_PROTOCOL_VERSION) {
        if (auth.kind === 'machine' && auth.runnerId !== anyHello.data.runnerId) {
          console.warn(`Runner ${anyHello.data.name} presented another machine's credential`)
          socket.close(STABLE_CLOSE_CODES.token, 'Missing or invalid runner token')
          return
        }
        this.#turnAway(anyHello.data)
        socket.close(STABLE_CLOSE_CODES.protocol, JSON.stringify({ protocol: STABLE_PROTOCOL_VERSION, commit: this.commit } satisfies StableRefusal))
        return
      }
      const parsed = runnerToStableSchema.safeParse(decoded)
      if (!parsed.success) {
        console.warn(`Runner protocol error (runner → Stable, ${protocolMessageType(decoded)}): ${parsed.error.message}`)
        return
      }
      const message = parsed.data
      if (message.type === 'hello') {
        if (runnerId !== null) return
        runnerId = message.runnerId
        helloDone = this.#hello(socket, auth, message)
        await helloDone
        return
      }
      if (runnerId === null) return
      await helloDone?.catch(() => undefined)
      const runner = this.#runners.get(runnerId)
      if (!runner || runner.socket !== socket || !runner.status.online) return
      // One bad message must not take the connection or the process down
      try {
        await this.#handle(message, runnerId)
      } catch (error) {
        console.error(`Runner message ${message.type} failed`, error)
      }
    }
    return {
      onMessage: (raw: string) => processMessage(raw).catch(error => console.error('Runner message failed', error)),
      onClose: () => {
        if (runnerId === null) return
        const runner = this.#runners.get(runnerId)
        if (runner?.socket !== socket) return
        this.#disconnected(runnerId, runner)
      }
    }
  }

  async #hello(socket: RunnerSocket, auth: RunnerAuth, message: RunnerHello): Promise<void> {
    const runnerId = message.runnerId
    let credential: string | undefined
    if (auth.kind === 'machine' && auth.runnerId !== runnerId) {
      console.warn(`Runner ${message.name} presented another machine's credential`)
      socket.close(STABLE_CLOSE_CODES.token, 'Missing or invalid runner token')
      return
    }
    if (auth.kind === 'join') {
      credential = this.#enroller?.enroll(auth.token, runnerId, message.name) ?? undefined
      if (!credential) {
        console.warn(`Runner ${message.name} presented a join token that has expired or was used`)
        socket.close(STABLE_CLOSE_CODES.token, 'Missing or invalid runner token')
        return
      }
    }
    if (auth.kind === 'machine') this.#enroller?.seen(runnerId, message.name)
    const old = this.#runners.get(runnerId)
    if (old?.socket) {
      old.socket.close(STABLE_CLOSE_CODES.replaced, 'Replaced by a newer runner connection')
      old.socket = null
      for (const app of this.#apps.values()) app.peer.runnerDisconnected(runnerId)
    }
    const now = new Date().toISOString()
    const apps = message.apps
    const differs = [...this.#apps].some(([name, app]) => toolContractReason(apps[name]?.toolContract, app.toolContract))
    // A failed attempt at this target releases the drain, so the runner can
    // still do setup work; code that differs alone keeps it from runs
    const failedHere = message.updateState === 'failed' && message.updateTarget === this.commit
    const wantsUpdate = differs || (!!message.autoUpdate && message.commit !== this.commit)
    const connection = ++this.#connections
    const runner: Runner = {
      socket,
      connection,
      apps,
      held: [],
      status: {
        id: runnerId,
        name: message.name,
        online: false,
        protocol: message.protocol,
        needsUpdate: false,
        connectedAt: now,
        lastHeartbeatAt: now,
        ...capacity(message),
        host: message.host,
        clis: message.clis,
        autoUpdate: message.autoUpdate,
        commit: message.commit,
        serverCommit: this.commit,
        behind: message.commit !== this.commit,
        draining: !!message.draining || (wantsUpdate && !failedHere),
        updateRequested: !!message.updateRequested,
        updateState: message.updateState ?? '',
        updateError: message.updateError ?? '',
        activeRunCount: Object.values(apps).reduce((n, app) => n + app.activeRuns.length, 0)
      }
    }
    this.#runners.set(runnerId, runner)
    // Nothing is sent to this runner until every app (including any that
    // attached while reconciliation ran) has reconciled what it says it runs
    const reconciledApps = new Set<App>()
    while (true) {
      const pending = [...this.#apps].filter(([, app]) => !reconciledApps.has(app))
      if (pending.length === 0) break
      for (const [, app] of pending) reconciledApps.add(app)
      await Promise.all(pending.map(([name, app]) =>
        app.peer.runnerConnected(runnerId, apps[name]?.activeRuns ?? []).catch(error => console.error(`${name} could not reconcile runner ${message.name}`, error))))
      if (this.#runners.get(runnerId) !== runner || runner.socket !== socket) return
    }
    if ([...this.#apps].some(([name, app]) => toolContractReason(apps[name]?.toolContract, app.toolContract)) && !failedHere) {
      runner.status.draining = true
    }
    runner.status.online = true
    const reasons = Object.fromEntries([...this.#apps].map(([name, app]) => [name, { toolContractReason: toolContractReason(apps[name]?.toolContract, app.toolContract) }]))
    this.#send(runner, { type: 'welcome', runtimeUpdates: true, runnerId, commit: this.commit, draining: runner.status.draining, updateRequested: runner.status.updateRequested, apps: reasons, ...(credential && { credential }) })
    const held = runner.held ?? []
    delete runner.held
    for (const { app, message } of held) this.#send(runner, { type: 'app', app, message })
    this.#publish()
  }

  #disconnected(runnerId: string, runner: Runner): void {
    runner.socket = null
    runner.status.online = false
    for (const app of this.#apps.values()) app.peer.runnerDisconnected(runnerId)
    this.#publish()
  }

  // A runner that vanished without a TCP FIN (a sleeping PC, D25) still looks
  // connected until the OS gives up on the socket, and everything sent to it
  // is lost meanwhile. If it was only slow, closing makes it reconnect, and
  // its hello reconciles the runs.
  dropSilent(now = Date.now()): void {
    for (const [id, runner] of this.#runners) {
      if (!runner.socket || !runner.status.online || now - Date.parse(runner.status.lastHeartbeatAt) <= RUNNER_STALE_MS) continue
      console.warn(`Runner ${runner.status.name} has sent no heartbeat for ${RUNNER_STALE_MS / 1000} s; dropping it`)
      const { socket } = runner
      this.#disconnected(id, runner)
      socket.close(STABLE_CLOSE_CODES.noHeartbeat, 'No heartbeat')
    }
  }

  // A runner on another protocol stays in the list as needing an update,
  // unless the same runner is connected on the right one
  #turnAway(message: AnyHello): void {
    const old = this.#runners.get(message.runnerId)
    if (old?.socket) return
    const now = new Date().toISOString()
    this.#runners.set(message.runnerId, {
      socket: null,
      connection: 0,
      apps: old?.apps ?? {},
      status: {
        id: message.runnerId,
        name: message.name || message.runnerId,
        online: false,
        protocol: message.protocol,
        needsUpdate: true,
        commit: message.commit,
        serverCommit: this.commit,
        behind: message.commit !== this.commit,
        draining: false,
        updateRequested: false,
        updateState: message.updateState ?? '',
        updateError: message.updateError ?? '',
        // It retries every few seconds: the first refusal is when it began waiting
        connectedAt: old?.status.needsUpdate ? old.status.connectedAt : now,
        lastHeartbeatAt: now,
        // An older hello may not carry capacity; keep what it last said
        ...capacity(message, old?.status)
      }
    })
    this.#publish()
  }

  // Shutdown: runners reconnect on their own with backoff
  disconnect(): void {
    for (const runner of this.#runners.values()) runner.socket?.close(1001, 'Stable shutting down')
  }

  isOnline(runnerId: string): boolean {
    const runner = this.#runners.get(runnerId)
    return !!runner?.socket && runner.status.online
  }

  pause(runnerId: string) {
    return this.#setPaused(runnerId, true)
  }

  resume(runnerId: string) {
    return this.#setPaused(runnerId, false)
  }

  async #setPaused(id: string, paused: boolean): Promise<RunnerInfo> {
    if (!this.#runners.has(id)) throw new RunnerOffline()
    if (this.#enroller) await this.#enroller.setPaused(id, paused)
    else if (paused) this.#paused.add(id)
    else this.#paused.delete(id)
    this.#publish()
    const runner = this.#runners.get(id)
    if (!runner) throw new RunnerOffline()
    return this.#info(id, runner, undefined)
  }

  drain(runnerId: string, updateRequested = false): RunnerInfo {
    const runner = this.#runners.get(runnerId)
    if (!runner?.socket || !runner.status.online) throw new RunnerOffline()
    this.#drain(runnerId, runner, updateRequested)
    this.#publish()
    return this.#info(runnerId, runner, undefined)
  }

  #drain(runnerId: string, runner: Runner, updateRequested: boolean): void {
    runner.status.draining = true
    runner.status.updateRequested ||= updateRequested
    this.#send(runner, { type: 'runner.drain', updateRequested: runner.status.updateRequested })
  }

  // Takes an offline machine off the list, revokes its credential and drops
  // its pause, so one that joins again under the same ID takes work
  forget(runnerId: string): void {
    const runner = this.#runners.get(runnerId)
    if (runner?.socket) throw new RunnerOnline()
    this.#runners.delete(runnerId)
    this.#paused.delete(runnerId)
    this.#enroller?.forget(runnerId)
    this.#publish()
  }

  #send(runner: Runner, message: StableToRunner): boolean {
    if (!runner.socket) return false
    try {
      runner.socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  #sendApp(app: string, runnerId: string, message: unknown): boolean {
    const runner = this.#runners.get(runnerId)
    if (!runner?.socket) return false
    if (!runner.status.online) {
      if (!runner.held) return false
      runner.held.push({ app, message })
      return true
    }
    return this.#send(runner, { type: 'app', app, message })
  }

  async #handle(message: Exclude<RunnerToStable, { type: 'hello' }>, runnerId: string): Promise<void> {
    const runner = this.#runners.get(runnerId)!
    switch (message.type) {
      case 'runner.update-status': {
        const failed = message.updateState === 'failed'
        Object.assign(runner.status, {
          draining: failed ? false : runner.status.draining || message.draining,
          updateRequested: failed ? false : runner.status.updateRequested || message.updateRequested,
          activeRunCount: message.activeRunCount,
          ...(message.updateState !== undefined && { updateState: message.updateState }),
          ...(message.updateError !== undefined && { updateError: message.updateError })
        })
        this.#publish()
        return
      }
      case 'runner.capacity':
        runner.status.runtimes = message.runtimes
        this.#publish()
        return
      case 'runner.draining':
        this.drain(runnerId, message.updateRequested)
        return
      case 'heartbeat': {
        if (message.host) runner.status.host = { ...runner.status.host, ...message.host }
        if (message.clis) runner.status.clis = message.clis
        if (message.runtimes) runner.status.runtimes = message.runtimes
        runner.status.lastHeartbeatAt = new Date().toISOString()
        for (const [name, known] of Object.entries(runner.apps)) {
          known.activeRuns = message.apps[name] ?? []
        }
        runner.status.activeRunCount = Object.values(runner.apps).reduce((n, app) => n + app.activeRuns.length, 0)
        this.#publish()
        await Promise.all([...this.#apps].map(async ([name, app]) => {
          try {
            await app.peer.runnerHeartbeat(runnerId, message.apps[name] ?? [], message.sentAt)
          } catch (error) {
            console.error(`${name} failed on a heartbeat`, error)
          }
        }))
        return
      }
      case 'app': {
        const app = this.#apps.get(message.app)
        if (app && app.peer.message(runnerId, message.message) !== false) return
        this.#hold(message.app, runnerId, message.message)
      }
    }
  }

  // An app that's restarting hears what its runs said meanwhile
  #hold(app: string, runnerId: string, message: unknown): void {
    if (!this.#detached.has(app) && this.#detached.size >= MAX_DETACHED_APPS) return
    const bytes = JSON.stringify(message).length
    const queue = this.#detached.get(app) ?? { bytes: 0, messages: [] }
    queue.messages.push({ runnerId, message, bytes })
    queue.bytes += bytes
    let drop = 0
    while (queue.bytes > DETACHED_BUFFER_BYTES && queue.messages.length - drop > 1) {
      queue.bytes -= queue.messages[drop++]!.bytes
    }
    if (drop > 0) queue.messages.splice(0, drop)
    this.#detached.set(app, queue)
  }
}

// A hello's capacity, checked: anything missing falls back to `fallback`
function capacity(message: Pick<AnyHello, 'slotSource' | 'slots' | 'runtimes' | 'roles'>, fallback?: RunnerCapacity): RunnerCapacity {
  return {
    slotSource: message.slotSource,
    slots: message.slots ?? fallback?.slots ?? 1,
    runtimes: message.runtimes ?? fallback?.runtimes ?? [],
    roles: message.roles ?? fallback?.roles ?? []
  }
}

function sameTools(a: ToolsEntry | null, b: ToolsEntry | null): boolean {
  return a?.url === b?.url && a?.catalogueHash === b?.catalogueHash
}
