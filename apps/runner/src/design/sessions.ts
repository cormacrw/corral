import type { DesignJob, DesignRunnerMessage } from '@corral/contracts'
import type { AgentExit } from '@corral/stable-protocol/agent'
import type { RunEvent } from '@corral/stable-protocol/events'
import type { ActiveRun } from '@corral/stable-protocol/protocol'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentEnv, exitSignal, terminate } from '../stable/agent-process.ts'
import type { AgentExit as ProcessExit, AgentProcess, AgentRuntime, RuntimeOptions } from '../stable/agent-runtime.ts'
import type { GitAuthor } from '../stable/config.ts'
import { git } from '../stable/exec.ts'
import type { ParsedLine } from '../stable/parsed-line.ts'
import { openRepo, remoteRef, type RepoTimeouts } from '../stable/repos.ts'
import { errorText } from '../stable/util.ts'
import { WarmSessions, type WarmSession } from '../stable/warm-sessions.ts'
import { addWorktree, headSha, keptWorktree } from '../stable/worktrees.ts'
import { buildIn, type CatalogBuild } from './catalog.ts'

// Design's session turns on this runner (D41): a designer agent in a writable
// worktree of the session's `design/session-<id>` branch, kept per session
// between turns, with its CLI process kept warm as D9's. After each turn the
// runner rebuilds the catalog in that worktree, asks Design whether its lease
// is still current, pushes the branch and uploads the bundle only if it is.
// No PR, no dev server, no port.
//
//   design/sessions/<sessionId>   the session's worktree, never swept
//   design/scratch/<sessionId>    the CLI adapter's own files

type TurnJob = Extract<DesignJob, { kind: 'session_turn' }>
type StopReason = 'stopped' | 'timed_out' | 'runner_shutdown' | 'superseded'
type Outcome = { kind: 'completed' | 'stuck' | 'failed' | 'stopped', summary: string }

const REPO_TIMEOUTS: RepoTimeouts = { repoSync: 10 * 60_000, casPush: 2 * 60_000 }
// How long a turn waits for Design to answer its push request before it
// gives up, pushing and uploading nothing
export const PUSH_PERMISSION_MS = 10 * 60_000
const SUMMARY_CHARS = 4_000

// Added to Design's instructions for every session turn
export const SESSION_NOTE = [
  'You are working in a live Design session on this project\'s components, in a writable checkout of the session branch.',
  'Commit your changes with git when you finish a change. Never push and never open a pull request: Corral pushes the branch and rebuilds the catalog preview after your turn.',
  'There is no submit_design tool in a session.'
].join('\n')
export const NO_CATALOG_NOTE = 'This project declares no catalog build (a ```corral-catalog block in .corral/agents/designer.md, CLAUDE.md or CORRAL.md), so no preview can be built. Make no changes; say that you are stuck and propose the declaration the project needs.'

interface Turn {
  job: TurnJob
  runtime: AgentRuntime | null
  warm: boolean
  cwd: string
  scratchDir: string
  systemPrompt: string
  fingerprint: string
  process: AgentProcess | null
  stop: { reason: StopReason, detail: string } | null
  agent: { sessionId: string | null, sawInit: boolean, rateLimit: { resetsAt: string | null } | null, runtimeError: string | null, signalledByCorral: boolean, killedBy: string | null, exitCode: number | null }
  transcript: RunEvent[]
  lastText: string
  build: AbortController
  permission: { commit: string, answer: (allowed: boolean) => void } | null
  timeoutTimer: NodeJS.Timeout | null
  done: Promise<void>
}

export interface DesignSessionsOptions {
  dataDir: string
  gitAuthor: GitAuthor | null
  runtimes: { get(id: string): AgentRuntime | undefined }
  // False while disconnected: the caller keeps the message for welcome
  send(message: DesignRunnerMessage): void
}

export function sessionWorktree(dataDir: string, sessionId: string): string {
  return join(dataDir, 'design', 'sessions', sessionId)
}

export class DesignSessions {
  #options: DesignSessionsOptions
  #warm = new WarmSessions<Turn>()
  // Running turns by session: one per session at a time
  #turns = new Map<string, Turn>()

  constructor(options: DesignSessionsOptions) {
    this.#options = options
  }

  activeRuns(): ActiveRun[] {
    return [...this.#turns.values()].map(turn => ({ runId: turn.job.turnId, leaseEpoch: turn.job.epoch }))
  }

  // Every session with a worktree here, for Design's placement
  async worktrees(): Promise<string[]> {
    const entries = await readdir(join(this.#options.dataDir, 'design', 'sessions'), { withFileTypes: true }).catch(() => [])
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  }

  start(job: TurnJob): void {
    const current = this.#turns.get(job.sessionId)
    if (current) {
      if (current.job.turnId === job.turnId || current.job.epoch >= job.epoch) return
      // Design moved the lease on: the old turn must not push or upload
      this.#stopTurn(current, 'superseded', 'A newer turn holds the session')
      void current.done.then(() => this.start(job))
      return
    }
    const runtime = this.#options.runtimes.get(job.runtime) ?? null
    const turn: Turn = {
      job,
      runtime,
      warm: job.idleSeconds > 0 && runtime?.spawnSession !== undefined,
      cwd: sessionWorktree(this.#options.dataDir, job.sessionId),
      scratchDir: join(this.#options.dataDir, 'design', 'scratch', job.sessionId),
      systemPrompt: '',
      fingerprint: '',
      process: null,
      stop: null,
      agent: { sessionId: null, sawInit: false, rateLimit: null, runtimeError: null, signalledByCorral: false, killedBy: null, exitCode: null },
      transcript: [],
      lastText: '',
      build: new AbortController(),
      permission: null,
      timeoutTimer: null,
      done: Promise.resolve()
    }
    this.#turns.set(job.sessionId, turn)
    turn.done = this.#run(turn)
      .catch((error: unknown) => this.#result(turn, { kind: 'error', message: errorText(error) }, null, null))
      .finally(() => {
        if (turn.timeoutTimer) clearTimeout(turn.timeoutTimer)
        if (this.#turns.get(job.sessionId) === turn) this.#turns.delete(job.sessionId)
      })
  }

  // Stop of the session: the turn under way ends, and its warm process dies
  // whether or not a turn is running in it. A stale Stop, for an epoch
  // older than the running turn's, leaves that turn and its process alone:
  // the process is reused across turns.
  stop(lease: { sessionId: string, turnId: string, epoch: number }, detail: string): void {
    const turn = this.#turns.get(lease.sessionId)
    if (turn && turn.job.epoch > lease.epoch) return
    if (turn) this.#stopTurn(turn, 'stopped', detail)
    void this.#warm.killKey(lease.sessionId)
  }

  permission(lease: { sessionId: string, turnId: string, epoch: number }, commit: string, allowed: boolean): void {
    const turn = this.#turns.get(lease.sessionId)
    if (!turn || turn.job.turnId !== lease.turnId || turn.job.epoch !== lease.epoch || turn.permission?.commit !== commit) return
    turn.permission.answer(allowed)
  }

  async shutdown(): Promise<void> {
    const live = [...this.#turns.values()]
    for (const turn of live) this.#stopTurn(turn, 'runner_shutdown', 'The runner is shutting down')
    await Promise.all([...live.map(turn => turn.done), this.#warm.killAll()])
  }

  #stopTurn(turn: Turn, reason: StopReason, detail: string): void {
    turn.stop ??= { reason, detail }
    turn.build.abort()
    turn.permission?.answer(false)
    if (turn.process) terminate(turn.process)
  }

  #events(turn: Turn, events: RunEvent[]): void {
    if (!events.length || turn.stop?.reason === 'superseded') return
    turn.transcript.push(...events)
    const { sessionId, turnId, epoch } = turn.job
    this.#options.send({ type: 'turn.events', sessionId, turnId, epoch, events })
  }

  async #run(turn: Turn): Promise<void> {
    const { job } = turn
    if (!turn.runtime) return this.#result(turn, { kind: 'error', message: `This runner has no agent runtime "${job.runtime}"` }, null, null)
    const prepared = await this.#prepare(turn)
    if (typeof prepared === 'string') return this.#result(turn, { kind: 'error', message: prepared }, null, null)
    const { repo, base } = prepared
    void this.worktrees().then(sessionIds => this.#options.send({ type: 'session.worktrees', sessionIds }))
    if (turn.stop) return this.#result(turn, stopExit(turn), null, null)

    turn.timeoutTimer = setTimeout(() => this.#stopTurn(turn, 'timed_out', `${job.timeoutSeconds} s`), job.timeoutSeconds * 1000)
    turn.timeoutTimer.unref()
    await this.#agent(turn)
    clearTimeout(turn.timeoutTimer)
    if (turn.stop) return this.#result(turn, stopExit(turn), null, null)
    const exit = agentExit(turn)

    // What the agent left uncommitted is the turn's too, under the runner's author
    const committed = await this.#commitLeftovers(turn)
    if (typeof committed !== 'string') {
      return this.#result(turn, { kind: 'error', message: committed?.error ?? 'Could not read the session branch after the turn' }, null, null)
    }
    const commit = committed

    let build: CatalogBuild | null = null
    if (job.declaration) {
      this.#options.send({ type: 'turn.rebuilding', sessionId: job.sessionId, turnId: job.turnId, epoch: job.epoch })
      build = await buildIn(turn.cwd, job.declaration, job.timeoutSeconds, turn.build.signal)
      // The build's output is not the session's work
      await git(['clean', '-fdxq', '--', job.declaration.folder], { cwd: turn.cwd })
    }
    if (turn.stop) return this.#result(turn, stopExit(turn), null, null)

    // D41: push and upload only under the lease. Design answers for the
    // current epoch only, so a stale runner hears no, or nothing.
    if (!await this.#askToPush(turn, commit)) {
      // Stopped while waiting: the turn still holds the lease, so Design
      // hears it stopped, with nothing pushed or uploaded
      if (turn.stop) return this.#result(turn, stopExit(turn), null, null)
      console.warn(`Design session ${job.sessionId}: turn ${job.turnId} lost its lease (epoch ${job.epoch}); not pushing or uploading`)
      return
    }
    let pushError: string | null = null
    if (commit !== base) {
      const pushed = await repo.casPush(job.branch, base ?? '', commit)
      pushError = pushed.error
    }
    const outcome = pushError ? { kind: 'failed' as const, summary: `Could not push ${job.branch}: ${pushError}` } : undefined
    this.#result(turn, exit, commit, build, outcome)
  }

  // The session's worktree, kept here or made from the pushed branch (a cold
  // start on this runner) or the default branch (the session's first turn).
  // Returns the branch's pushed commit, the push's compare-and-swap base.
  async #prepare(turn: Turn): Promise<{ repo: ReturnType<typeof openRepo>, base: string | null } | string> {
    const { job, cwd } = turn
    await mkdir(turn.scratchDir, { recursive: true })
    const repo = openRepo(this.#options.dataDir, job.repository, REPO_TIMEOUTS)
    const syncError = await repo.sync()
    if (syncError) return `Could not fetch ${job.repository}: ${syncError}`
    const error = await repo.withLock(async () => {
      await repo.git(['worktree', 'prune'])
      const pushed = await repo.revParse(remoteRef(job.branch))
      if (await keptWorktree(repo.bare, cwd)) {
        // Another runner pushed turns while this one was away: the pushed
        // branch is the session's, so this copy catches up to it
        if (pushed && (await git(['merge-base', '--is-ancestor', pushed, 'HEAD'], { cwd })).code !== 0) {
          const reset = await git(['reset', '--hard', '--quiet', pushed], { cwd })
          if (reset.code !== 0) return reset.stderr.trim() || 'git reset failed'
          await git(['clean', '-fdq'], { cwd })
        }
        return null
      }
      await mkdir(join(cwd, '..'), { recursive: true })
      return addWorktree(repo.bare, cwd, ['-B', job.branch, cwd, pushed ?? job.commit])
    })
    if (error) return error
    const base = await repo.revParse(remoteRef(job.branch))
    const project = await readFile(join(cwd, '.corral', 'agents', 'designer.md'), 'utf8').catch(() => '')
    turn.systemPrompt = [job.systemPrompt, project.trim() && `# The project's designer instructions\n\n${project.trim()}`, SESSION_NOTE, job.declaration ? '' : NO_CATALOG_NOTE]
      .filter(Boolean).join('\n\n')
    turn.fingerprint = createHash('sha256').update(JSON.stringify([turn.systemPrompt, cwd])).digest('hex')
    return { repo, base }
  }

  async #agent(turn: Turn): Promise<void> {
    const { job, agent } = turn
    let warm = await this.#warm.take(job.sessionId, { sessionId: job.resumeSessionId, runtime: job.runtime, model: job.model, fingerprint: turn.fingerprint })
    if (warm && !turn.warm) {
      await this.#warm.kill(warm)
      warm = null
    }
    if (warm) {
      agent.sessionId = warm.sessionId
      agent.sawInit = true
      this.#noteExit(turn, await this.#warm.turn(turn, warm, job.prompt))
      return
    }
    await this.#spawn(turn, job.prompt, job.resumeSessionId)
    // D9: a lost CLI session isn't fatal; Design's fallback carries the record
    if (job.resumeSessionId && job.fallbackPrompt !== null && !agent.sawInit && !turn.stop) {
      this.#events(turn, [{ type: 'system', text: 'The previous agent session could not be resumed; starting a fresh one from the saved conversation' }])
      Object.assign(agent, { sessionId: null, rateLimit: null, runtimeError: null, killedBy: null })
      await this.#spawn(turn, job.fallbackPrompt, null)
    }
  }

  async #spawn(turn: Turn, prompt: string, resume: string | null): Promise<void> {
    if (turn.stop) return
    turn.agent.signalledByCorral = false
    const options = await this.#runtimeOptions(turn, prompt, resume)
    if (turn.stop) return
    if (!turn.warm) {
      const process = turn.runtime!.spawn(options)
      turn.process = process
      const exit = await process.exited
      turn.agent.exitCode = exit.code
      this.#noteExit(turn, exit)
      return
    }
    const warm: WarmSession<Turn> = this.#warm.add(turn.job.sessionId, { runtime: turn.job.runtime, model: turn.job.model, fingerprint: turn.fingerprint }, turn.runtime!.spawnSession!(options), turn.job.idleSeconds, () => {})
    this.#noteExit(turn, await this.#warm.turn(turn, warm, prompt))
  }

  async #runtimeOptions(turn: Turn, prompt: string, resume: string | null): Promise<RuntimeOptions> {
    const options: RuntimeOptions = {
      cwd: turn.cwd,
      scratchDir: turn.scratchDir,
      noRepository: false,
      systemPrompt: turn.systemPrompt,
      mcpServers: {},
      model: turn.job.model,
      resumeSessionId: resume,
      quietResume: true,
      gitAuthor: this.#options.gitAuthor,
      // A warm process answers whichever turn of its session is running
      onLine: (raw, parsed) => this.#onLine(this.#turns.get(turn.job.sessionId) ?? turn, parsed),
      prompt
    }
    return await turn.runtime!.prepare?.(options) ?? options
  }

  #onLine(turn: Turn, parsed: ParsedLine): void {
    const { agent } = turn
    if (parsed.sessionId) {
      agent.sawInit = true
      agent.sessionId = parsed.sessionId
    }
    if (parsed.rateLimit) agent.rateLimit = parsed.rateLimit
    if (parsed.result) agent.runtimeError = parsed.result.isError ? parsed.result.text || 'The agent runtime ended with an error' : null
    for (const event of parsed.events) if (event.type === 'message') turn.lastText = event.text
    this.#events(turn, parsed.events)
  }

  #noteExit(turn: Turn, exit: ProcessExit | null): void {
    const signal = exit && !turn.stop && !turn.agent.signalledByCorral ? exitSignal(exit) : null
    if (signal) turn.agent.killedBy = signal
  }

  // The branch's head after the turn, or why the agent's leftovers could not
  // be committed: pushing without them would drop the turn's work silently
  async #commitLeftovers(turn: Turn): Promise<string | null | { error: string }> {
    const env = agentEnv(process.env, this.#options.gitAuthor)
    const status = await git(['status', '--porcelain'], { cwd: turn.cwd })
    if (status.code !== 0) return { error: `git status failed: ${status.stderr.trim()}` }
    if (status.stdout.trim()) {
      for (const args of [['add', '-A'], ['commit', '--quiet', '--no-verify', '-m', `Design session turn ${turn.job.turnId}`]]) {
        const result = await git(args, { cwd: turn.cwd, env })
        if (result.code !== 0) return { error: `Could not commit the turn's uncommitted changes: ${result.stderr.trim() || `git ${args[0]} failed`}` }
      }
    }
    return headSha(turn.cwd)
  }

  // Resolves true only when Design says this turn's epoch still holds the lease
  #askToPush(turn: Turn, commit: string): Promise<boolean> {
    const { sessionId, turnId, epoch } = turn.job
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => answer(false), PUSH_PERMISSION_MS)
      timer.unref()
      const answer = (allowed: boolean) => {
        clearTimeout(timer)
        turn.permission = null
        resolve(allowed && !turn.stop)
      }
      turn.permission = { commit, answer }
      this.#options.send({ type: 'push.request', sessionId, turnId, epoch, commit })
    })
  }

  #result(turn: Turn, exit: AgentExit, commit: string | null, build: CatalogBuild | null, outcome?: Outcome): void {
    // A superseded turn's epoch is stale: Design would refuse it anyway
    if (turn.stop?.reason === 'superseded') return
    const { sessionId, turnId, epoch } = turn.job
    this.#options.send({
      type: 'job.result',
      result: {
        kind: 'session_turn', sessionId, turnId, epoch,
        agentSessionId: turn.agent.sessionId, exit,
        transcript: turn.transcript,
        outcome: outcome ?? outcomeOf(turn, exit),
        commit, build, touched: []
      }
    })
  }
}

function agentExit(turn: Turn): AgentExit {
  const { agent } = turn
  if (agent.rateLimit) return { kind: 'rate_limited', resetsAt: agent.rateLimit.resetsAt }
  if (agent.killedBy) return { kind: 'signalled', signal: agent.killedBy }
  if (agent.runtimeError) return { kind: 'error', message: agent.runtimeError }
  return { kind: 'exited', code: agent.exitCode }
}

function stopExit(turn: Turn): AgentExit {
  switch (turn.stop?.reason) {
    case 'timed_out': return { kind: 'timed_out', limitSeconds: turn.job.timeoutSeconds }
    case 'runner_shutdown': return { kind: 'runner_shutdown' }
    default: return { kind: 'stopped', reason: turn.stop?.detail ?? '' }
  }
}

function outcomeOf(turn: Turn, exit: AgentExit): Outcome {
  const summary = turn.lastText.slice(0, SUMMARY_CHARS)
  switch (exit.kind) {
    case 'stopped':
    case 'timed_out':
    case 'runner_shutdown':
      return { kind: 'stopped', summary: exit.kind === 'stopped' ? exit.reason ?? '' : exit.kind }
    case 'exited':
      if (exit.code === 0 || exit.code === null) {
        return turn.job.declaration ? { kind: 'completed', summary } : { kind: 'stuck', summary: summary || NO_CATALOG_NOTE }
      }
      return { kind: 'failed', summary: summary || `The agent exited with code ${exit.code}` }
    case 'error': return { kind: 'failed', summary: exit.message }
    case 'rate_limited': return { kind: 'failed', summary: 'The agent hit a usage limit' }
    case 'signalled': return { kind: 'failed', summary: `The agent was killed by ${exit.signal}` }
  }
}
