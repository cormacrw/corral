import {
  parseRefusal,
  protocolMessageType,
  RUNNER_HEARTBEAT_MS,
  RUNNER_PATH,
  STABLE_CLOSE_CODES,
  STABLE_MAX_MESSAGE_BYTES,
  STABLE_PROTOCOL_VERSION,
  stableToRunnerSchema,
  type ActiveRun,
  type RunnerToStable
} from '@corral/stable-protocol/protocol'
import type { RunnerCapacity } from '@corral/stable-protocol/status'
import WebSocket from 'ws'
import type { Credentials } from './credential.ts'
import type { UpdateStatus } from './update-status.ts'
import { errorText } from './util.ts'

// One app's code on this runner (Factory's run manager, a Docs indexer, …).
// It hears only its own app's messages, and sends only as that app.
export interface Capability {
  app: string
  // The hash of the app's runner contract, compared with the app's own: a
  // runner whose code differs takes no work from that app until it updates
  toolContract: string
  // The app's work in flight, for hello and heartbeats; includes runs still
  // flushing their last report
  activeRuns(): ActiveRun[]
  onMessage(message: unknown): void
  // Stable took this runner; a reason means its code for the app differs
  onWelcome?(toolContractReason: string | null): void
  onDisconnected?(): void
}

// What a capability sends through
export interface AppChannel {
  // Open, hello'd and welcomed: a message sent now reaches the app
  readonly connected: boolean
  // False when it can't be sent now; the capability keeps it if it must arrive
  send(message: unknown): boolean
  refreshUpdateStatus(): Promise<void>
}

interface ConnectionHandlers {
  // Read on connect and once a minute while connected
  capacity(refresh?: boolean): Promise<RunnerCapacity>
  // Host usage and the CLI rows of the last check, for the machine's detail.
  // Read after each heartbeat; it must not run a CLI check.
  details?(): Promise<Pick<RunnerCapacity, 'host' | 'clis'>>
  onStatus(status: 'connected' | 'disconnected', detail?: string): void
}

const MIN_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 30_000
// The soonest to retry after a refusal that won't change right away: the
// protocol, a newer connection with this ID or the token
const REFUSED_DELAY_MS = 15_000
const REFUSED_CODES = new Set<number>([STABLE_CLOSE_CODES.protocol, STABLE_CLOSE_CODES.replaced, STABLE_CLOSE_CODES.token])
const HANDSHAKE_TIMEOUT_MS = 15_000
// Heartbeats in a row with nothing back before the socket counts as dead. Two,
// so a busy Stable isn't mistaken for a lost one.
const MISSED_HEARTBEATS_LIMIT = 2

// The runner's outbound connection to Stable (D34). Reconnects with backoff
// forever; heartbeats run on their own timer so agent work can't delay them
// (architecture.md, runner rule 1). Apps' traffic goes through it in
// envelopes, each app's in the order its capability sent it.
export class StableConnection {
  #url: string
  #credentials: Credentials
  #identity: { runnerId: string, name: string }
  #handlers: ConnectionHandlers
  #capabilities = new Map<string, Capability>()
  #socket: WebSocket | null = null
  #heartbeat: NodeJS.Timeout | null = null
  #runtimePoll: NodeJS.Timeout | null = null
  #lastRuntimes: string[] = []
  #lastUpdateSent = ''
  #updatePoll: NodeJS.Timeout | null = null
  #polling = false
  #retry: NodeJS.Timeout | null = null
  #backoff = MIN_BACKOFF_MS
  #closed = false
  // Stable drops anything that comes before this socket's hello, and apps
  // hear nothing before the welcome
  #helloSent = false
  #welcomed = false

  readonly updateStatus: UpdateStatus

  constructor(stableUrl: URL, identity: { runnerId: string, name: string }, handlers: ConnectionHandlers, credentials: Credentials, updateStatus: UpdateStatus) {
    this.updateStatus = updateStatus
    this.#credentials = credentials
    const url = new URL(RUNNER_PATH, stableUrl)
    url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:'
    this.#url = url.href
    this.#identity = identity
    this.#handlers = handlers
  }

  // Each app's code registers before start()
  add(capability: Capability): AppChannel {
    this.#capabilities.set(capability.app, capability)
    const connected = () => this.connected
    return {
      get connected() {
        return connected()
      },
      send: message => this.#sendApp(capability.app, message),
      refreshUpdateStatus: () => this.refreshUpdateStatus()
    }
  }

  // Open, hello'd and welcomed
  get connected(): boolean {
    return this.#welcomed && this.#helloSent && this.#socket?.readyState === WebSocket.OPEN
  }

  // Every app's runs, including ones still flushing their terminal report
  activeRunCount(): number {
    let count = 0
    for (const capability of this.#capabilities.values()) count += capability.activeRuns().length
    return count
  }

  start(): void {
    this.#closed = false
    void this.#pollUpdateStatus()
    this.#open()
    this.#updatePoll = setInterval(() => void this.#pollUpdateStatus(), 1000)
  }

  // Settings and the periodic check share the same per-connection baseline.
  reportRuntimes(runtimes: string[]): void {
    if (!this.connected || !this.#runtimePoll) return
    if (runtimes.length === this.#lastRuntimes.length && runtimes.every(id => this.#lastRuntimes.includes(id))) return
    if (this.#send({ type: 'runner.capacity', runtimes })) this.#lastRuntimes = runtimes
  }

  async #pollRuntimes(socket: WebSocket): Promise<void> {
    try {
      const { runtimes } = await this.#handlers.capacity(true)
      if (this.#socket === socket) this.reportRuntimes(runtimes)
    } catch (error) {
      console.warn(`Could not refresh this runner's runtimes: ${errorText(error)}`)
    }
  }

  async #pollUpdateStatus(): Promise<void> {
    // A stalled disk mustn't stack up polls
    if (this.#polling) return
    this.#polling = true
    try {
      await this.updateStatus.refresh(this.activeRunCount())
    } finally {
      this.#polling = false
    }
    const state = this.updateStatus
    if (!this.#helloSent || this.#socket?.readyState !== WebSocket.OPEN) return
    const message: RunnerToStable = { type: 'runner.update-status', draining: state.draining, updateRequested: state.updateRequested, activeRunCount: this.activeRunCount(), updateState: state.updateState, updateError: state.updateError }
    const json = JSON.stringify(message)
    if (json !== this.#lastUpdateSent && this.#send(message)) this.#lastUpdateSent = json
  }

  // Writes the status file if it changed; the 1 s poll reads the updater's answer
  refreshUpdateStatus(): Promise<void> {
    return this.updateStatus.write(this.activeRunCount())
  }

  #sendApp(app: string, message: unknown): boolean {
    if (!this.connected) return false
    return this.#send({ type: 'app', app, message })
  }

  #send(message: RunnerToStable): boolean {
    if (!this.#helloSent || this.#socket?.readyState !== WebSocket.OPEN) return false
    try {
      this.#socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  close(): void {
    this.#closed = true
    if (this.#updatePoll) clearInterval(this.#updatePoll)
    this.#updatePoll = null
    if (this.#retry) clearTimeout(this.#retry)
    this.#retry = null
    this.#stopConnectionTimers()
    if (this.#socket?.readyState === WebSocket.CONNECTING) this.#socket.terminate()
    else this.#socket?.close()
  }

  #open(): void {
    const token = this.#credentials.token()
    const socket = new WebSocket(this.#url, { handshakeTimeout: HANDSHAKE_TIMEOUT_MS, maxPayload: STABLE_MAX_MESSAGE_BYTES, headers: token ? { authorization: `Bearer ${token}` } : {} })
    this.#socket = socket
    this.#helloSent = false
    this.#welcomed = false
    const liveness = { answered: true, missed: 0 }

    socket.on('open', () => void this.#hello(socket, liveness))
    socket.on('pong', () => {
      liveness.answered = true
    })
    socket.on('message', (data) => {
      liveness.answered = true
      let decoded: unknown
      try {
        decoded = JSON.parse(String(data))
      } catch {
        console.warn('Runner protocol error (Stable → runner, <invalid JSON>): Invalid JSON syntax')
        return
      }
      const parsed = stableToRunnerSchema.safeParse(decoded)
      if (!parsed.success) {
        console.warn(`Runner protocol error (Stable → runner, ${protocolMessageType(decoded)}): ${parsed.error.message}`)
        return
      }
      const message = parsed.data
      switch (message.type) {
        case 'welcome': {
          // Only now has Stable taken this runner: a socket that opens and is
          // refused has to keep backing off
          this.#backoff = MIN_BACKOFF_MS
          this.#welcomed = true
          // Older protocol 6 servers don't understand runner.capacity.
          if (message.runtimeUpdates && !this.#runtimePoll) {
            this.#runtimePoll = setInterval(() => void this.#pollRuntimes(socket), 60_000)
          }
          if (message.credential) void this.#credentials.save(message.credential).catch(error => console.error(`Could not save this machine's credential: ${errorText(error)}`))
          this.updateStatus.server(message.commit)
          if (message.draining) this.updateStatus.drain(message.updateRequested)
          if (this.updateStatus.draining) this.#send({ type: 'runner.draining', updateRequested: this.updateStatus.updateRequested })
          for (const capability of this.#capabilities.values()) {
            const reason = message.apps[capability.app]?.toolContractReason ?? null
            if (reason) console.warn(reason)
            capability.onWelcome?.(reason)
          }
          this.#handlers.onStatus('connected')
          void this.refreshUpdateStatus()
          break
        }
        case 'runner.drain':
          this.updateStatus.drain(message.updateRequested)
          void this.refreshUpdateStatus()
          break
        case 'app': {
          const capability = this.#capabilities.get(message.app)
          if (capability) capability.onMessage(message.message)
          else console.warn(`A message for ${message.app}, whose code this runner doesn't have`)
        }
      }
    })
    socket.on('close', (code, reason) => {
      if (this.#socket !== socket) return
      this.#stopConnectionTimers()
      const refusal = code === STABLE_CLOSE_CODES.protocol ? parseRefusal(reason.toString()) : null
      if (refusal) this.updateStatus.refused(refusal.commit)
      void this.refreshUpdateStatus()
      this.#socket = null
      const wasWelcomed = this.#welcomed
      this.#welcomed = false
      if (wasWelcomed) for (const capability of this.#capabilities.values()) capability.onDisconnected?.()
      this.#handlers.onStatus('disconnected', reason.toString() || `code ${code}`)
      this.#scheduleReconnect(code)
    })
    // 'close' follows every 'error'; reconnecting happens there
    socket.on('error', () => {})
  }

  #apps(): Record<string, { toolContract: string, activeRuns: ActiveRun[] }> {
    return Object.fromEntries([...this.#capabilities.values()].map(c => [c.app, { toolContract: c.toolContract, activeRuns: c.activeRuns() }]))
  }

  async #hello(socket: WebSocket, liveness: { answered: boolean, missed: number }): Promise<void> {
    this.#lastUpdateSent = ''
    let capacity: RunnerCapacity
    try {
      capacity = await this.#handlers.capacity()
    } catch (error) {
      console.warn(`Could not read this runner's capacity: ${errorText(error)}`)
      socket.terminate()
      return
    }
    // That took seconds, and the socket may have gone meanwhile
    if (this.#socket !== socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({
      type: 'hello',
      protocol: STABLE_PROTOCOL_VERSION,
      commit: this.updateStatus.commit,
      draining: this.updateStatus.draining,
      updateRequested: this.updateStatus.updateRequested,
      autoUpdate: this.updateStatus.autoUpdate,
      updateTarget: this.updateStatus.serverCommit ?? '',
      updateState: this.updateStatus.updateState,
      updateError: this.updateStatus.updateError,
      ...this.#identity,
      ...capacity,
      apps: this.#apps()
    } satisfies RunnerToStable))
    this.#lastRuntimes = capacity.runtimes
    this.#helloSent = true
    // Never wait for filesystem I/O on the heartbeat path: each heartbeat sends
    // the last snapshot, and the next one is read behind it.
    let details = usage(capacity)
    let refreshing = false
    this.#heartbeat = setInterval(() => {
      // A half-open connection stays OPEN until the kernel gives up, so silence
      // is the only sign of it. Anything from Stable counts as an answer.
      liveness.missed = liveness.answered ? 0 : liveness.missed + 1
      if (liveness.missed >= MISSED_HEARTBEATS_LIMIT) {
        socket.terminate()
        return
      }
      liveness.answered = false
      // Display only. Runtimes change through runner.capacity alone, so a
      // snapshot taken earlier can't undo a sign-in or sign-out reported since.
      this.#send({ type: 'heartbeat', ...details, sentAt: Date.now(), apps: Object.fromEntries([...this.#capabilities.values()].map(c => [c.app, c.activeRuns()])) })
      // Keeps proxies from dropping an idle socket (D12)
      socket.ping()
      if (refreshing || !this.#handlers.details) return
      refreshing = true
      void this.#handlers.details().then((next) => {
        details = usage(next)
      }).catch(() => console.warn('Could not refresh machine details')).finally(() => {
        refreshing = false
      })
    }, RUNNER_HEARTBEAT_MS)
  }

  #scheduleReconnect(code: number): void {
    if (this.#closed) return
    if (this.#retry) clearTimeout(this.#retry)
    const floor = REFUSED_CODES.has(code) ? REFUSED_DELAY_MS : MIN_BACKOFF_MS / 2
    // Jittered, so runners that lost the same Stable don't all return at once
    const delay = floor + Math.random() * (Math.max(this.#backoff, floor * 2) - floor)
    this.#retry = setTimeout(() => {
      this.#retry = null
      this.#open()
    }, delay)
    this.#backoff = Math.min(this.#backoff * 2, MAX_BACKOFF_MS)
  }

  #stopConnectionTimers(): void {
    if (this.#runtimePoll) clearInterval(this.#runtimePoll)
    this.#runtimePoll = null
    if (this.#heartbeat) clearInterval(this.#heartbeat)
    this.#heartbeat = null
  }
}

// What a heartbeat repeats: the host figures that change, and the CLI rows
function usage({ host, clis }: Pick<RunnerCapacity, 'host' | 'clis'>): Pick<RunnerCapacity, 'host' | 'clis'> {
  return { clis, host: host && { load: host.load, freeMemory: host.freeMemory, diskFree: host.diskFree, diskTotal: host.diskTotal } }
}
