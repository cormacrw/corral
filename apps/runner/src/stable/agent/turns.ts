import type { AgentAppMessage, AgentExit, AgentJob, AgentRunnerMessage, AgentStart } from '@corral/stable-protocol/agent'
import type { RunEvent } from '@corral/stable-protocol/events'
import type { ActiveRun } from '@corral/stable-protocol/protocol'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { exitSignal, terminate } from '../agent-process.ts'
import { gh } from '../exec.ts'
import type { AgentExit as ProcessExit, AgentProcess, AgentRuntime, McpServer, RuntimeOptions } from '../agent-runtime.ts'
import type { GitAuthor } from '../config.ts'
import type { AppChannel } from '../connection.ts'
import { Outbox } from '../outbox.ts'
import type { ParsedLine } from '../parsed-line.ts'
import { RunSpool } from '../spool.ts'
import { RunTimer } from '../timings.ts'
import type { ToolServer } from '../tool-server.ts'
import { runUsage } from '../usage.ts'
import { errorText } from '../util.ts'
import { WarmSessions, type WarmSession } from '../warm-sessions.ts'
import { TurnTools } from './tools.ts'
import { prepareWorkspace, releaseWorkspace, spoolDir, sweepIdleWorkspaces, turnPaths, type TurnPaths } from './workspace.ts'

// An app's agent turns on this runner (D36, docs/reins.md §1): start, run the
// CLI one-shot or in a warm session kept per warm key, serve the turn's tools,
// tell the app what happened in order, stop and end. What Factory's run
// manager does for a PM turn, with nothing of Factory's in it: the app sends
// the prompt, instructions and tools, and gets the transcript back.

type StopReason = 'stopped' | 'timed_out' | 'runner_shutdown'

// How often a turn's start sweeps the app's idle folders
const SWEEP_EVERY_MS = 60 * 60_000
type TurnPhase = 'workspace_prepare' | 'agent_cold_start' | 'agent_resume' | 'agent_warm_turn'
type TurnTraffic = Extract<AgentRunnerMessage, { type: 'agent.started' | 'agent.events' | 'agent.ended' }>
type UsageEvent = Extract<RunEvent, { type: 'usage' }>

interface Turn {
  start: AgentStart
  turnId: string
  epoch: number
  // Null when the runner has no such runtime; the turn ends at once
  runtime: AgentRuntime | null
  // Its process stays warm for the warm key's next turn
  warm: boolean
  // What a warm process must have been started with to take this turn
  fingerprint: string
  paths: TurnPaths
  outbox: Outbox<TurnTraffic>
  spool: RunSpool | null
  timer: RunTimer<TurnPhase>
  // The first stop wins: it's what cut the turn off
  stop: { reason: StopReason, detail: string } | null
  process: AgentProcess | null
  agent: {
    sessionId: string | null
    // agent.started has gone out
    started: boolean
    // The init line arrived, so the CLI really started (a failed --resume never gets there)
    sawInit: boolean
    resumeFailed: boolean
    rateLimit: { resetsAt: string | null } | null
    runtimeError: string | null
    // Corral signalled the process outside a stop, so its signal isn't a stranger's
    signalledByCorral: boolean
    killedBy: string | null
    exitCode: number | null
    usage: UsageEvent | null
    usageBase: UsageEvent | null
  }
  ended: boolean
  timeoutTimer: NodeJS.Timeout | null
  unregisterTools: (() => void) | null
}

export interface AgentTurnsOptions {
  dataDir: string
  gitAuthor: GitAuthor | null
  runtimes: { get(id: string): AgentRuntime | undefined }
  channel: AppChannel
  toolServer: ToolServer
}

export class AgentTurns {
  #app: string
  #options: AgentTurnsOptions
  #tools: TurnTools
  #warm = new WarmSessions<Turn>()
  #turns = new Map<string, Turn>()
  #lastSweep = 0
  // A sweep under way; turns wait for it before touching their folders
  #sweeping: Promise<void> = Promise.resolve()

  constructor(app: string, options: AgentTurnsOptions) {
    this.#app = app
    this.#options = options
    this.#tools = new TurnTools(app, message => this.#send(message), options.toolServer)
  }

  #send(message: AgentRunnerMessage): boolean {
    return this.#options.channel.send(message)
  }

  // For hello and heartbeats, so the app's reconciliation works as for
  // Factory's runs. A turn that ended but hasn't said so is still listed.
  activeRuns(): ActiveRun[] {
    return [...this.#turns.values()].map(turn => ({ runId: turn.turnId, leaseEpoch: turn.epoch }))
  }

  // Stable took this runner again: what each turn's outbox kept goes out now
  welcomed(): void {
    for (const turn of [...this.#turns.values()]) turn.outbox.drain()
  }

  connectionLost(): void {
    this.#tools.connectionLost()
  }

  handle(message: AgentAppMessage): void {
    switch (message.type) {
      case 'agent.start':
        this.start(message)
        return
      case 'agent.stop':
        this.stop(message.turnId, 'stopped', message.reason)
        return
      case 'tool.result':
        this.#tools.answered(message)
        return
      case 'job.request':
        this.#job(message.jobId, message.job)
    }
  }

  start(start: AgentStart): void {
    if (this.#turns.has(start.turnId)) return
    const runtime = this.#options.runtimes.get(start.runtime) ?? null
    const turn: Turn = {
      start,
      turnId: start.turnId,
      epoch: start.epoch,
      runtime,
      warm: start.warm !== null && start.warm.idleSeconds > 0 && runtime?.spawnSession !== undefined,
      fingerprint: createHash('sha256').update(JSON.stringify([start.systemPrompt, start.tools, start.workspace])).digest('hex'),
      paths: turnPaths(this.#options.dataDir, this.#app, start),
      outbox: new Outbox<TurnTraffic>(message => this.#send(message), {
        events: events => ({ type: 'agent.events', turnId: start.turnId, epoch: start.epoch, events }),
        eventsOf: message => message.type === 'agent.events' ? message.events : null,
        isEnd: message => message.type === 'agent.ended'
      }, () => this.#finished(turn)),
      spool: null,
      timer: new RunTimer<TurnPhase>(),
      stop: null,
      process: null,
      agent: { sessionId: null, started: false, sawInit: false, resumeFailed: false, rateLimit: null, runtimeError: null, signalledByCorral: false, killedBy: null, exitCode: null, usage: null, usageBase: null },
      ended: false,
      timeoutTimer: null,
      unregisterTools: null
    }
    this.#turns.set(start.turnId, turn)
    this.#sweep()
    void this.#options.channel.refreshUpdateStatus()
    this.#run(turn).catch((error: unknown) => this.#end(turn, { kind: 'error', message: errorText(error) }))
  }

  stop(turnId: string, reason: StopReason, detail: string): void {
    const turn = this.#turns.get(turnId)
    if (!turn || turn.ended) return
    turn.outbox.note(`${reason === 'timed_out' ? 'Time limit reached' : 'Stopping'}: ${detail}`)
    turn.stop ??= { reason, detail }
    // Still setting up: the start path checks `stop` before spawning
    if (turn.process) terminate(turn.process)
  }

  // Runner shutdown (PRD §9.3): stop every agent, wait for the grace period,
  // and tell the app its turns were interrupted
  async shutdown(): Promise<void> {
    const live = [...this.#turns.values()].filter(turn => !turn.ended)
    for (const turn of live) this.stop(turn.turnId, 'runner_shutdown', 'The runner is shutting down')
    await Promise.all([...live.map(turn => turn.process?.exited), this.#warm.killAll()])
    for (const turn of live) this.#end(turn, stopExit(turn))
  }

  #sweep(): void {
    const now = Date.now()
    if (now - this.#lastSweep < SWEEP_EVERY_MS) return
    this.#lastSweep = now
    const inUse = (path: string) => [...this.#turns.values()].some(turn => turn.paths.cwd === path || turn.paths.scratchDir === path)
    this.#sweeping = sweepIdleWorkspaces(this.#options.dataDir, this.#app, inUse, now)
      .catch((error: unknown) => console.warn(`Could not sweep ${this.#app}'s idle agent folders: ${errorText(error)}`))
  }

  #job(jobId: string, job: AgentJob): void {
    if (job.kind === 'github') {
      githubRead(job.path).then(
        data => this.#send({ type: 'job.result', jobId, ok: true, result: { kind: 'github', data } }),
        (error: unknown) => this.#send({ type: 'job.result', jobId, ok: false, error: errorText(error) })
      )
      return
    }
    const runtime = this.#options.runtimes.get(job.runtime)
    const answer = runtime
      ? runtime.ask(job.prompt, { model: job.model, timeoutMs: job.timeoutMs })
      : Promise.reject(new Error(`This runner has no agent runtime "${job.runtime}"`))
    answer.then(
      text => this.#send({ type: 'job.result', jobId, ok: true, result: { kind: 'ask', text } }),
      (error: unknown) => this.#send({ type: 'job.result', jobId, ok: false, error: errorText(error) })
    )
  }

  async #run(turn: Turn): Promise<void> {
    const { start, agent } = turn
    if (!turn.runtime) {
      this.#end(turn, { kind: 'error', message: `This runner has no agent runtime "${start.runtime}"` })
      return
    }
    await mkdir(spoolDir(this.#options.dataDir, this.#app), { recursive: true })
    turn.spool = new RunSpool(turn.paths.spool, error => turn.outbox.note(`The runner stopped keeping a local copy of this transcript: ${error}`))
    if (start.workspace.kind === 'checkout' && !start.resumeSessionId) turn.outbox.note(`Checking out ${start.workspace.repository} at ${start.workspace.ref}`)
    await this.#sweeping
    const error = await turn.timer.during('workspace_prepare', () => prepareWorkspace(this.#options.dataDir, start, turn.paths))
    if (error) {
      this.#end(turn, { kind: 'error', message: error })
      return
    }
    if (turn.stop) {
      this.#end(turn, stopExit(turn))
      return
    }

    // The warm key's process takes the turn if it can. A turn that keeps
    // none still ends one, so two processes never hold one session.
    let warm = start.warm ? await this.#warm.take(start.warm.key, { sessionId: start.resumeSessionId, runtime: start.runtime, model: start.model, fingerprint: turn.fingerprint }) : null
    if (warm && !turn.warm) {
      await this.#warm.kill(warm)
      warm = null
    }
    if (warm) {
      this.#startTimeout(turn)
      agent.sessionId = warm.sessionId
      agent.sawInit = true
      this.#started(turn)
      this.#noteExit(turn, await turn.timer.during('agent_warm_turn', () => this.#warm.turn(turn, warm, start.prompt)))
      turn.outbox.flush()
    } else {
      await this.#coldStart(turn)
    }

    if (turn.ended) return
    if (turn.stop) this.#end(turn, stopExit(turn))
    else if (agent.rateLimit) this.#end(turn, { kind: 'rate_limited', resetsAt: agent.rateLimit.resetsAt })
    else if (agent.killedBy) this.#end(turn, { kind: 'signalled', signal: agent.killedBy })
    else if (agent.runtimeError) this.#end(turn, { kind: 'error', message: agent.runtimeError })
    else this.#end(turn, { kind: 'exited', code: agent.exitCode })
  }

  #startTimeout(turn: Turn): void {
    const seconds = turn.start.timeoutSeconds
    turn.timeoutTimer = setTimeout(() => this.stop(turn.turnId, 'timed_out', `${seconds} s`), seconds * 1000)
    turn.timeoutTimer.unref()
  }

  async #coldStart(turn: Turn): Promise<void> {
    const { start, agent } = turn
    // A warm process serves its own tools, since it outlives this turn
    let mcpServers: Record<string, McpServer> = {}
    if (!turn.warm) {
      const served = this.#tools.serve(start.tools, () => turn)
      turn.unregisterTools = served.unregister
      mcpServers = served.mcpServers
    }
    this.#startTimeout(turn)
    await this.#spawn(turn, start.prompt, start.resumeSessionId, mcpServers)
    // D9: a lost agent session isn't fatal; the app's fallback carries the record
    if (start.resumeSessionId && start.fallbackPrompt !== null && !agent.sawInit && !turn.stop && !turn.ended) {
      turn.outbox.note('The previous agent session could not be resumed; starting a fresh one from the saved conversation')
      agent.sessionId = null
      agent.rateLimit = null
      agent.runtimeError = null
      agent.killedBy = null
      agent.resumeFailed = true
      await this.#spawn(turn, start.fallbackPrompt, null, mcpServers)
    }
    if (!agent.started) this.#started(turn)
  }

  async #spawn(turn: Turn, prompt: string, resume: string | null, mcpServers: Record<string, McpServer>): Promise<void> {
    if (turn.stop || turn.ended) return
    const { agent } = turn
    agent.signalledByCorral = false
    agent.usageBase = agent.usage
    const exit = await turn.timer.during(resume ? 'agent_resume' : 'agent_cold_start', async () => {
      if (!turn.warm) return this.#spawnOnce(turn, prompt, resume, mcpServers)
      const warm = await this.#spawnWarm(turn, prompt, resume)
      return warm ? this.#warm.turn(turn, warm, prompt) : { code: null, signal: null }
    })
    turn.outbox.flush()
    // A failed --resume waits: the fresh session that replaces it is the one
    // the app must record, or its next turn tries the dead one again
    if (!agent.started && !(resume && !agent.sawInit)) this.#started(turn)
    this.#noteExit(turn, exit)
  }

  async #spawnOnce(turn: Turn, prompt: string, resume: string | null, mcpServers: Record<string, McpServer>): Promise<ProcessExit> {
    const options = await this.#runtimeOptions(turn, prompt, resume, mcpServers, (raw, parsed) => this.#onLine(turn, raw, parsed))
    // A stop that came during that wait found no process to signal
    if (turn.stop || turn.ended) return { code: null, signal: null }
    const process = turn.runtime!.spawn(options)
    turn.process = process
    const exit = await process.exited
    turn.agent.exitCode = exit.code
    return exit
  }

  // A process kept for the warm key's next turns. Tool calls and output go
  // to whichever turn it is answering.
  async #spawnWarm(turn: Turn, prompt: string, resume: string | null): Promise<WarmSession<Turn> | null> {
    let warm: WarmSession<Turn> | null = null
    const tools = this.#tools.serve(turn.start.tools, () => warm?.run ?? null)
    try {
      const options = await this.#runtimeOptions(turn, prompt, resume, tools.mcpServers, (raw, parsed) => {
        if (warm?.run) this.#onLine(warm.run, raw, parsed)
      })
      if (turn.stop || turn.ended) {
        tools.unregister()
        return null
      }
      const { start } = turn
      warm = this.#warm.add(start.warm!.key, { runtime: start.runtime, model: start.model, fingerprint: turn.fingerprint }, turn.runtime!.spawnSession!(options), start.warm!.idleSeconds, tools.unregister)
      return warm
    } catch (error) {
      // The route belongs to a process that never started
      tools.unregister()
      throw error
    }
  }

  async #runtimeOptions(turn: Turn, prompt: string, resume: string | null, mcpServers: Record<string, McpServer>, onLine: RuntimeOptions['onLine']): Promise<RuntimeOptions> {
    const { start, paths } = turn
    const options: RuntimeOptions = {
      cwd: paths.cwd,
      scratchDir: paths.scratchDir,
      noRepository: start.workspace.kind === 'scratch',
      systemPrompt: start.systemPrompt,
      mcpServers,
      model: start.model,
      resumeSessionId: resume,
      // A conversation's next turn adds no "Session started" note
      quietResume: true,
      gitAuthor: this.#options.gitAuthor,
      onLine,
      prompt
    }
    return await turn.runtime!.prepare?.(options) ?? options
  }

  #noteExit(turn: Turn, exit: ProcessExit | null): void {
    const signal = exit && !turn.stop && !turn.agent.signalledByCorral ? exitSignal(exit) : null
    if (signal) {
      turn.agent.killedBy = signal
      turn.outbox.note(`The agent was killed by ${signal}, which Corral did not send`)
    }
  }

  #onLine(turn: Turn, raw: string, parsed: ParsedLine): void {
    const { agent } = turn
    if (raw) turn.spool?.write(raw)
    if (parsed.sessionId) {
      agent.sawInit = true
      agent.sessionId = parsed.sessionId
      if (!agent.started) this.#started(turn)
    }
    if (parsed.rateLimit) agent.rateLimit = parsed.rateLimit
    if (parsed.result) agent.runtimeError = parsed.result.isError ? parsed.result.text || 'The agent runtime ended with an error' : null
    turn.timer.observe(parsed.events)
    if (!turn.ended) turn.outbox.events(parsed.events.map(event => event.type === 'usage' ? runUsage(agent, event) : event))
  }

  #started(turn: Turn): void {
    turn.agent.started = true
    turn.outbox.post({ type: 'agent.started', turnId: turn.turnId, epoch: turn.epoch, agentSessionId: turn.agent.sessionId, ...(turn.agent.resumeFailed ? { resumeFailed: true } : {}) })
  }

  #end(turn: Turn, exit: AgentExit): void {
    if (turn.ended) return
    turn.ended = true
    if (turn.timeoutTimer) clearTimeout(turn.timeoutTimer)
    this.#tools.cancelTurn(turn.turnId)
    turn.outbox.close()
    turn.unregisterTools?.()
    turn.spool?.close()
    turn.outbox.post({ type: 'agent.ended', turnId: turn.turnId, epoch: turn.epoch, exit, agentSessionId: turn.agent.sessionId, timings: turn.timer.finish() })
  }

  // The app has been told, or as told as it can be without an ack
  #finished(turn: Turn): void {
    this.#turns.delete(turn.turnId)
    void this.#options.channel.refreshUpdateStatus()
    void turn.spool?.remove().catch((error: unknown) => console.warn(`Agent turn ${turn.turnId}: could not remove its transcript copy: ${errorText(error)}`))
    void releaseWorkspace(this.#options.dataDir, turn.start, turn.paths)
  }
}

function stopExit(turn: Turn): AgentExit {
  switch (turn.stop?.reason) {
    case 'timed_out': return { kind: 'timed_out', limitSeconds: turn.start.timeoutSeconds }
    case 'runner_shutdown': return { kind: 'runner_shutdown' }
    default: return { kind: 'stopped', reason: turn.stop?.detail ?? '' }
  }
}

const GITHUB_READ_TIMEOUT_MS = 60_000

// A GET of GitHub's REST API with the runner's own `gh` login (D8): the
// app never sees a credential, and can't write
async function githubRead(path: string): Promise<unknown> {
  const result = await gh(['api', '-X', 'GET', '-H', 'Accept: application/vnd.github+json', '--', path], { timeoutMs: GITHUB_READ_TIMEOUT_MS })
  if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `gh api ${path} failed`)
  return JSON.parse(result.stdout)
}
