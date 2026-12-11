import WebSocket from 'ws'
import { RunnerOffline, type AppPeer, type AppSession, type ToolRegistry } from './hub.ts'
import { APPS_PATH, protocolMessageType, STABLE_MAX_MESSAGE_BYTES, STABLE_PROTOCOL_VERSION, stableToAppSchema, type AppToStable, type RegisteredTools, type ToolsEntry } from '@corral/stable-protocol/protocol'
import { emptyStatus, summarise, type RunnerInfo, type RunnerStatus } from '@corral/stable-protocol/status'

const MIN_BACKOFF_MS = 500
const MAX_BACKOFF_MS = 10_000

// An app's link to a standalone Stable service (D34). It gives the app the same
// AppSession an in-process hub would, so the app can't tell them apart: runner
// traffic arrives on the peer, and while the link is down every runner reads
// as offline.
export class StableAppClient implements AppSession, ToolRegistry {
  #url: string
  #app: string
  #toolContract: string | null
  #token: string
  #peer: AppPeer
  #socket: WebSocket | null = null
  #welcomed = false
  #closed = false
  #backoff = MIN_BACKOFF_MS
  #retry: NodeJS.Timeout | null = null
  #status: RunnerStatus = emptyStatus(STABLE_PROTOCOL_VERSION)
  #inUse: Record<string, number> = {}
  // This app's tools, said again on every attach; and every app's, as Stable last said
  #ownTools: ToolsEntry | null = null
  #registry: RegisteredTools[] = []
  #toolListeners = new Set<(apps: RegisteredTools[]) => void>()
  #ready: Promise<void>
  #markReady!: () => void

  constructor(stableUrl: string | URL, options: { app: string, toolContract: string | null, token: string, peer: AppPeer }) {
    const url = new URL(APPS_PATH, stableUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : url.protocol === 'http:' ? 'ws:' : url.protocol
    this.#url = url.href
    this.#app = options.app
    this.#toolContract = options.toolContract
    this.#token = options.token
    this.#peer = options.peer
    this.#ready = new Promise(resolve => this.#markReady = resolve)
  }

  get connected(): boolean {
    return this.#welcomed && this.#socket?.readyState === WebSocket.OPEN
  }

  // Resolves once Stable has welcomed the app the first time
  ready(): Promise<void> {
    return this.#ready
  }

  start(): void {
    this.#closed = false
    if (this.#socket && (this.#socket.readyState === WebSocket.OPEN || this.#socket.readyState === WebSocket.CONNECTING)) return
    if (this.#retry) {
      clearTimeout(this.#retry)
      this.#retry = null
    }
    this.#open()
  }

  close(): void {
    this.#closed = true
    if (this.#retry) {
      clearTimeout(this.#retry)
      this.#retry = null
    }
    const socket = this.#socket
    this.#socket = null
    this.#welcomed = false
    if (socket?.readyState === WebSocket.CONNECTING) socket.terminate()
    else socket?.close()
  }

  send(runnerId: string, message: unknown): boolean {
    if (!this.connected || !this.#online(runnerId)) return false
    return this.#write({ type: 'send', runnerId, message })
  }

  setInUse(counts: ReadonlyMap<string, number>): void {
    this.#inUse = Object.fromEntries(counts)
    this.#write({ type: 'in-use', counts: this.#inUse })
  }

  drain(runnerId: string, updateRequested: boolean): RunnerInfo {
    const runner = this.#status.runners.find(r => r.id === runnerId)
    if (!runner?.online || !this.connected) throw new RunnerOffline()
    this.#write({ type: 'drain', runnerId, updateRequested })
    return { ...runner, draining: true, updateRequested: runner.updateRequested || updateRequested }
  }

  status(): RunnerStatus {
    return this.#status
  }

  detach(): void {
    this.close()
  }

  registerTools(tools: ToolsEntry | null): void {
    this.#ownTools = tools
    this.#write({ type: 'app.tools', tools })
  }

  tools(): RegisteredTools[] {
    return this.#registry
  }

  onTools(listener: (apps: RegisteredTools[]) => void): () => void {
    this.#toolListeners.add(listener)
    return () => this.#toolListeners.delete(listener)
  }

  #online(runnerId: string): boolean {
    return !!this.#status.runners.find(r => r.id === runnerId && r.online)
  }

  #write(message: AppToStable): boolean {
    if (this.#socket?.readyState !== WebSocket.OPEN) return false
    try {
      this.#socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  #open(): void {
    const socket = new WebSocket(this.#url, { maxPayload: STABLE_MAX_MESSAGE_BYTES, headers: { authorization: `Bearer ${this.#token}` } })
    this.#socket = socket
    this.#welcomed = false
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'app.hello', protocol: STABLE_PROTOCOL_VERSION, app: this.#app, toolContract: this.#toolContract } satisfies AppToStable))
    })
    socket.on('message', (data) => {
      let decoded: unknown
      try {
        decoded = JSON.parse(String(data))
      } catch {
        return
      }
      const parsed = stableToAppSchema.safeParse(decoded)
      if (!parsed.success) {
        console.warn(`App protocol error (Stable → app, ${protocolMessageType(decoded)}): ${parsed.error.message}`)
        return
      }
      const message = parsed.data
      switch (message.type) {
        case 'app.welcome':
          this.#welcomed = true
          this.#backoff = MIN_BACKOFF_MS
          this.#write({ type: 'in-use', counts: this.#inUse })
          if (this.#ownTools) this.#write({ type: 'app.tools', tools: this.#ownTools })
          this.#markReady()
          return
        case 'status':
          this.#status = message.status
          this.#peer.status(message.status)
          return
        case 'runner.connected':
          void this.#peer.runnerConnected(message.runnerId, message.activeRuns)
            .catch(error => console.error('Runner reconciliation failed', error))
            .finally(() => {
              if (this.#socket === socket) this.#write({ type: 'runner.reconciled', runnerId: message.runnerId, connection: message.connection })
            })
          return
        case 'runner.heartbeat':
          void Promise.resolve(this.#peer.runnerHeartbeat(message.runnerId, message.activeRuns, message.sentAt)).catch(error => console.error('Runner heartbeat failed', error))
          return
        case 'runner.disconnected':
          this.#peer.runnerDisconnected(message.runnerId)
          return
        case 'message':
          this.#peer.message(message.runnerId, message.message)
          return
        case 'tools':
          this.#registry = message.apps
          for (const listener of this.#toolListeners) listener(message.apps)
      }
    })
    socket.on('close', () => {
      if (this.#socket !== socket) return
      this.#socket = null
      const wasWelcomed = this.#welcomed
      this.#welcomed = false
      if (wasWelcomed) {
        console.warn('Lost the Stable service; reconnecting…')
        // Every runner is out of reach until Stable answers again
        const offline = this.#status.runners.map(r => ({ ...r, online: false }))
        for (const runner of this.#status.runners) if (runner.online) this.#peer.runnerDisconnected(runner.id)
        this.#status = summarise(offline, this.#status.protocol)
        this.#peer.status(this.#status)
      }
      if (this.#closed) return
      if (this.#retry) clearTimeout(this.#retry)
      this.#retry = setTimeout(() => {
        this.#retry = null
        this.#open()
      }, this.#backoff * (0.5 + Math.random() / 2))
      this.#retry.unref()
      this.#backoff = Math.min(this.#backoff * 2, MAX_BACKOFF_MS)
    })
    socket.on('error', () => {})
  }
}
