import { DESIGN_APP, FACTORY_APP, RUNNER_PROTOCOL_VERSION, RUNNER_ROLES, type AgentTool, type DesignAppMessage, type DesignJob, type DesignRunnerMessage, type RunnerMessage, type ServerMessage, type SetupJobResult } from '@corral/contracts'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import type { RunnerHello, RunnerToStable, StableToRunner } from '@corral/stable'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { AGENT_RUNTIME_IDS } from '@corral/core'
import { DESIGN_READS_APP, LIBRARY_APP, REINS_APP } from '@corral/contracts/app-links'
import type { AgentAppMessage, AgentRunnerMessage, AgentStart } from '@corral/stable-protocol/agent'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import WebSocket from 'ws'
import type { EventBus } from './events.ts'

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Resolves once the server has handled run.started for the run, whose last
// step publishes run.updated. Subscribe before sending it.
export function runStartHandled(bus: EventBus, runId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const unsubscribe = bus.subscribe((event) => {
      if (event.type !== 'run.updated' || event.run.id !== runId) return
      clearTimeout(timer)
      unsubscribe()
      resolve()
    })
    const timer = setTimeout(() => {
      unsubscribe()
      reject(new Error(`run.started for ${runId} was not handled within 5 s`))
    }, 5000)
  })
}

// What fake runners, in tests and the demo, say is installed
const FAKE_CLIS = [{ id: 'claude', version: '2.1.0', signedIn: true }, { id: 'codex', version: '0.52.0', signedIn: true }, { id: 'antigravity', version: '1.5.28', signedIn: true }] as const satisfies Extract<SetupJobResult, { kind: 'detect_clis' }>['clis']

// Answers to the setup jobs any fake runner can do the same way
export function answerSetupJob(job: Extract<ServerMessage, { type: 'job.request' }>['job']): SetupJobResult | null {
  if (job.kind === 'cleanup_worktrees') return { kind: 'cleanup_worktrees', removed: [`worktrees/${job.taskId ?? job.parentId}`], kept: [] }
  if (job.kind === 'sweep_worktrees') return { kind: 'sweep_worktrees', removed: [], kept: [] }
  if (job.kind === 'detect_clis') return { kind: 'detect_clis', clis: [...FAKE_CLIS] }
  return null
}

type ActiveRuns = { runId: string, leaseEpoch: number }[]

// What a fake runner hears: Factory's own messages, unwrapped from Stable's
// envelopes, Stable's welcome and drain, and Reins' agent turns (D36). A
// turn's agent.stop also arrives as a run.stop for its turn id, so a test
// waits for either the same way.
export type FakeReceived = ServerMessage | Exclude<StableToRunner, { type: 'app' }> | AgentStart

// A Reins turn as a test drives it: named like a Factory run, so the helpers
// that send run.* for a run id speak the agent protocol for it instead
export interface TurnJob {
  turn: true
  role: 'pm'
  runId: string
  leaseEpoch: number
  // The conversation, as Factory's PM jobs named their Plan session
  planSessionId: string
  agentSessionId: string | null
  prompt: string
  fallbackPrompt: string | null
  runtime: string
  model: string | null
  repository: string
  defaultBranch: string
  start: AgentStart
}

export type CatalogBuildJob = Extract<DesignJob, { kind: 'catalog_build' }>
export type SessionTurnJob = Extract<DesignJob, { kind: 'session_turn' }>
export type VersionFreezeJob = Extract<DesignJob, { kind: 'version_freeze' }>

export function turnJob(start: AgentStart): TurnJob {
  return {
    turn: true, role: 'pm', runId: start.turnId, leaseEpoch: start.epoch, planSessionId: start.warm?.key ?? '', agentSessionId: start.resumeSessionId,
    prompt: start.prompt, fallbackPrompt: start.fallbackPrompt, runtime: start.runtime, model: start.model,
    repository: start.workspace.kind === 'checkout' ? start.workspace.repository : '', defaultBranch: start.workspace.kind === 'checkout' ? start.workspace.ref : '', start
  }
}

// What a fake runner says, with Factory's runs where Stable keeps them per
// app (D34): a hello or heartbeat lists only Factory's runs
// otherApps: code for other apps on the network, by contract hash
export type FakeHello = Omit<RunnerHello, 'type' | 'apps' | 'commit'> & { commit?: string, toolContract?: string, activeRuns?: ActiveRuns, turns?: ActiveRuns, reinsContract?: string, otherApps?: Record<string, string> }
export type FakeSent =
  | RunnerMessage
  | ({ type: 'hello' } & FakeHello)
  | { type: 'heartbeat', sentAt?: number, activeRuns: ActiveRuns, turns?: ActiveRuns }
  | Extract<RunnerToStable, { type: 'runner.capacity' | 'runner.draining' | 'runner.update-status' }>

// The Stable wire form of what a fake runner says. It takes Reins' agent
// turns too, as every runner does (apps/runner).
export function toStable(message: FakeSent): RunnerToStable {
  if (message.type === 'hello') {
    const { activeRuns = [], turns = [], toolContract = AGENT_TOOL_CONTRACT, reinsContract = AGENT_CONTRACT, otherApps = {}, type, ...rest } = message
    const others = Object.fromEntries(Object.entries(otherApps).map(([app, contract]) => [app, { toolContract: contract, activeRuns: [] }]))
    return { type, ...rest, commit: rest.commit ?? 'development', apps: { [LIBRARY_APP]: { toolContract: reinsContract, activeRuns: [] }, [DESIGN_APP]: { toolContract: DESIGN_CONTRACT, activeRuns: [] }, [DESIGN_READS_APP]: { toolContract: reinsContract, activeRuns: [] }, ...others, [FACTORY_APP]: { toolContract, activeRuns }, [REINS_APP]: { toolContract: reinsContract, activeRuns: turns } } }
  }
  if (message.type === 'heartbeat') return { type: 'heartbeat', ...(message.sentAt !== undefined && { sentAt: message.sentAt }), apps: { [FACTORY_APP]: message.activeRuns, [REINS_APP]: message.turns ?? [] } }
  if (message.type === 'runner.capacity' || message.type === 'runner.draining' || message.type === 'runner.update-status') return message
  return { type: 'app', app: FACTORY_APP, message }
}

// What a runner hears, with Factory's messages out of their envelopes
export function unwrap(wire: StableToRunner): FakeReceived {
  return wire.type === 'app' ? wire.message as ServerMessage : wire
}

// A Factory-shaped message about a Reins turn, in the agent protocol
function toAgent(message: RunnerMessage): AgentRunnerMessage | null {
  switch (message.type) {
    case 'run.started': return { type: 'agent.started', turnId: message.runId, epoch: message.leaseEpoch, agentSessionId: message.agentSessionId, ...(message.resumeFailed && { resumeFailed: true }) }
    case 'run.events': return { type: 'agent.events', turnId: message.runId, epoch: message.leaseEpoch, events: message.events }
    case 'run.ended': return { type: 'agent.ended', turnId: message.runId, epoch: message.leaseEpoch, exit: message.exit, agentSessionId: null }
    case 'tool.call': return { type: 'tool.call', turnId: message.runId, epoch: message.leaseEpoch, callId: message.callId, tool: message.tool, input: message.input }
    default: return null
  }
}

// A fake runner: a WebSocket client that records what the server sends and
// lets tests, and the demo (src/demo/), answer as a runner would
export class FakeRunner {
  socket: WebSocket
  received: FakeReceived[] = []
  #waiters: { match: (m: FakeReceived) => boolean, resolve: (m: FakeReceived) => void }[] = []
  #listeners = new Set<(m: FakeReceived) => void>()
  // Reins' turns this runner was given, whose run.* messages go to Reins
  #turns = new Set<string>()

  // Answers Reins' `ask` jobs (conversation titles); throwing answers with an
  // error, so the fallback title stays unless a test says otherwise
  onAsk: (prompt: string) => string | Promise<string> = () => {
    throw new Error('No title in tests')
  }

  // Answers setup jobs the server sends (e.g. cleanup_worktrees). Both CLIs
  // are installed and signed in unless a test says otherwise. Throwing
  // answers with an error; session titles fail unless a test says otherwise,
  // so the fallback title stays, and it has no git to integrate or rebase
  // with. Release notes jobs are left to each test.
  onJob: (job: Extract<ServerMessage, { type: 'job.request' }>['job']) => SetupJobResult | null | Promise<SetupJobResult | null> = (job) => {
    if (job.kind === 'inbox_message') throw new Error('No message in tests')
    if (job.kind === 'session_title') throw new Error('No title in tests')
    if (job.kind.startsWith('integration_') || job.kind.startsWith('delivery_rebase_')) throw new Error('No git in tests')
    return answerSetupJob(job)
  }

  constructor(socket: WebSocket) {
    this.socket = socket
    socket.on('message', (data) => {
      const wire = JSON.parse(String(data)) as StableToRunner
      if (wire.type === 'app' && wire.app === REINS_APP) {
        this.#reins(wire.message as AgentAppMessage)
        return
      }
      if (wire.type === 'app' && wire.app === DESIGN_APP) {
        const message = wire.message as DesignAppMessage
        if (message.type !== 'job.request') this.designReceived.push(message)
        else if (message.job.kind === 'catalog_build') this.catalogBuilds.push(message.job)
        else if (message.job.kind === 'version_freeze') this.versionFreezes.push(message.job)
        else this.sessionTurns.push(message.job)
        return
      }
      // Design's GitHub reads (D41): no gh here, as for Library's
      if (wire.type === 'app' && wire.app === DESIGN_READS_APP) {
        const message = wire.message as AgentAppMessage
        if (message.type === 'job.request') this.socket.send(JSON.stringify({ type: 'app', app: DESIGN_READS_APP, message: { type: 'job.result', jobId: message.jobId, ok: false, error: 'No GitHub on a fake runner' } } satisfies RunnerToStable))
        return
      }
      const message = wire.type === 'app' ? wire.message as ServerMessage : wire
      for (const listener of this.#listeners) listener(message)
      if (message.type === 'job.request') {
        void (async () => {
          try {
            const result = await this.onJob(message.job)
            if (result) this.send({ type: 'job.result', jobId: message.jobId, ok: true, result })
          } catch (error) {
            this.send({ type: 'job.result', jobId: message.jobId, ok: false, error: (error as Error).message })
          }
        })()
      }
      this.#receive(message)
    })
  }

  #receive(message: FakeReceived): void {
    this.received.push(message)
    const index = this.#waiters.findIndex(w => w.match(message))
    if (index >= 0) this.#waiters.splice(index, 1)[0]!.resolve(message)
  }

  // Reins' agent protocol (D36): a turn starts, is stopped, a tool answers,
  // or a title is asked for
  #reins(message: AgentAppMessage): void {
    switch (message.type) {
      case 'agent.start':
        this.#turns.add(message.turnId)
        for (const listener of this.#listeners) listener(message)
        this.#receive(message)
        return
      case 'agent.stop': {
        const stop = { type: 'run.stop' as const, runId: message.turnId, reason: message.reason }
        for (const listener of this.#listeners) listener(stop)
        this.#receive(stop)
        return
      }
      case 'tool.result':
        this.#receive(message as unknown as ServerMessage)
        return
      case 'job.request': {
        const { job } = message
        if (job.kind !== 'ask') return
        void (async () => {
          try {
            const text = await this.onAsk(job.prompt)
            this.#sendReins({ type: 'job.result', jobId: message.jobId, ok: true, result: { kind: 'ask', text } })
          } catch (error) {
            this.#sendReins({ type: 'job.result', jobId: message.jobId, ok: false, error: (error as Error).message })
          }
        })()
      }
    }
  }

  // Design's catalog builds this runner was given (D41), oldest first; a
  // test answers one with sendDesign
  catalogBuilds: CatalogBuildJob[] = []
  // Design's session turns, and its stops and push answers (D41)
  sessionTurns: SessionTurnJob[] = []
  designReceived: Exclude<DesignAppMessage, { type: 'job.request' }>[] = []
  // Screenshot jobs for versions being frozen (D41)
  versionFreezes: VersionFreezeJob[] = []

  sendDesign(message: DesignRunnerMessage): void {
    this.socket.send(JSON.stringify({ type: 'app', app: DESIGN_APP, message } satisfies RunnerToStable))
  }

  #sendReins(message: AgentRunnerMessage): void {
    this.socket.send(JSON.stringify({ type: 'app', app: REINS_APP, message } satisfies RunnerToStable))
  }

  // The next Reins turn for the conversation, as a test drives it
  async turn(conversationId: string): Promise<TurnJob> {
    return this.nextTurn(job => job.planSessionId === conversationId)
  }

  async nextTurn(match: (job: TurnJob) => boolean = () => true): Promise<TurnJob> {
    return turnJob(await this.next('agent.start', m => match(turnJob(m))))
  }

  // Takes every role and runtime with plenty of slots unless a test says otherwise
  static async connect(url: string, activeRuns: { runId: string, leaseEpoch: number }[] = [], runnerId = 'r1', capacity: Partial<FakeHello> = {}): Promise<FakeRunner> {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/runner`)
    const runner = new FakeRunner(socket)
    await new Promise(resolve => socket.once('open', resolve))
    runner.send({ type: 'hello', protocol: RUNNER_PROTOCOL_VERSION, commit: 'development', runnerId, name: runnerId, activeRuns, slots: 10, runtimes: [...AGENT_RUNTIME_IDS], roles: [...RUNNER_ROLES], ...capacity })
    await runner.next('welcome')
    return runner
  }

  // run.* and tool.call for a Reins turn go to Reins in its own words
  send(message: FakeSent): void {
    const agent = 'runId' in message && this.#turns.has(message.runId) ? toAgent(message as RunnerMessage) : null
    if (agent) this.#sendReins(agent)
    else this.socket.send(JSON.stringify(toStable(message)))
  }

  // Every message as it arrives, unwrapped
  subscribe(listener: (m: FakeReceived) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  next<T extends FakeReceived['type']>(type: T, match: (m: Extract<FakeReceived, { type: T }>) => boolean = () => true): Promise<Extract<FakeReceived, { type: T }>> {
    const matcher = (m: FakeReceived) => m.type === type && match(m as Extract<FakeReceived, { type: T }>)
    const already = this.received.find(matcher)
    if (already) {
      this.received.splice(this.received.indexOf(already), 1)
      return Promise.resolve(already as Extract<FakeReceived, { type: T }>)
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        match: matcher,
        resolve: (m: FakeReceived) => {
          clearTimeout(timer)
          const index = this.received.indexOf(m)
          if (index >= 0) this.received.splice(index, 1)
          resolve(m as Extract<FakeReceived, { type: T }>)
        }
      }
      const timer = setTimeout(() => {
        const index = this.#waiters.indexOf(waiter)
        if (index >= 0) this.#waiters.splice(index, 1)
        reject(new Error(`No ${type} message within 5 s`))
      }, 5000)
      this.#waiters.push(waiter)
    })
  }

  async call(runId: string, leaseEpoch: number, tool: AgentTool | string, input: unknown) {
    const callId = `call-${Math.random()}`
    this.send({ type: 'tool.call', callId, runId, leaseEpoch, tool, input })
    return this.next('tool.result', m => m.callId === callId)
  }

  close(): void {
    this.socket.close()
  }
}
