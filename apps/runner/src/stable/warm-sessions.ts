import type { AgentExit, AgentProcess, AgentSession } from './agent-runtime.ts'
import { terminate } from './agent-process.ts'

// Agent processes kept alive between turns of one conversation, so the next
// message skips startup (D9): Factory's PM sessions, an app's warm agent
// turns. One holds no concurrency slot while idle (D13): the slot belongs to
// the turn, which ended.

// What a warm process needs of the turn it is answering
export interface WarmTurn {
  process: AgentProcess | null
  // Set when the turn is being stopped
  stop: object | null
  agent: { sessionId: string | null, exitCode: number | null, signalledByCorral: boolean }
}

// What a process must have been started with to take a turn. `fingerprint`
// covers anything else fixed at spawn, such as its instructions and tools.
export interface WarmMatch {
  sessionId: string | null
  runtime: string
  model: string | null
  fingerprint?: string
}

export interface WarmSession<T extends WarmTurn> {
  key: string
  session: AgentSession
  runtime: string
  model: string | null
  fingerprint: string | undefined
  // The agent session it holds, known once the init line arrives
  sessionId: string | null
  // The turn it is answering; null while idle
  run: T | null
  alive: boolean
  idleSeconds: number
  idleTimer: NodeJS.Timeout | null
  unregisterTools: () => void
}

export class WarmSessions<T extends WarmTurn> {
  #warm = new Map<string, WarmSession<T>>()
  #reserved = new Set<WarmSession<T>>()

  // The key's warm process, if it can take this turn. One that can't (dead,
  // busy, another agent session, runtime, model or fingerprint) is killed,
  // and the turn cold-starts with a resume as usual.
  async take(key: string, match: WarmMatch): Promise<WarmSession<T> | null> {
    const warm = this.#warm.get(key)
    if (!warm) return null
    if (warm.alive && warm.run === null && !this.#reserved.has(warm) && warm.sessionId !== null && warm.sessionId === match.sessionId && warm.runtime === match.runtime && warm.model === match.model && warm.fingerprint === match.fingerprint) {
      this.#reserved.add(warm)
      if (warm.idleTimer) clearTimeout(warm.idleTimer)
      warm.idleTimer = null
      return warm
    }
    await this.kill(warm)
    return null
  }

  add(key: string, match: Omit<WarmMatch, 'sessionId'>, session: AgentSession, idleSeconds: number, unregisterTools: () => void): WarmSession<T> {
    const existing = this.#warm.get(key)
    if (existing) void this.kill(existing)
    const warm: WarmSession<T> = {
      key,
      session,
      runtime: match.runtime,
      model: match.model,
      fingerprint: match.fingerprint,
      sessionId: null,
      run: null,
      alive: true,
      idleSeconds,
      idleTimer: null,
      unregisterTools
    }
    this.#warm.set(key, warm)
    void session.exited.then(() => {
      warm.alive = false
      this.#drop(warm)
    })
    return warm
  }

  // Sends one turn and waits for its result line. Returns null when the
  // process answered and stays warm, or its exit when it ended instead.
  async turn(run: T, warm: WarmSession<T>, prompt: string): Promise<AgentExit | null> {
    this.#reserved.delete(warm)
    if (warm.idleTimer) clearTimeout(warm.idleTimer)
    warm.idleTimer = null
    warm.run = run
    run.process = warm.session
    // A stop that arrived while the turn was setting up
    if (run.stop) {
      void this.kill(warm)
    } else {
      warm.session.send(prompt)
    }
    const result = await warm.session.nextResult()
    warm.run = null
    if (result === null) {
      const exit = await warm.session.exited
      run.agent.exitCode = exit.code
      return exit
    }
    run.agent.exitCode = result.isError ? 1 : 0
    warm.sessionId = run.agent.sessionId
    // A stopped turn already took its process down
    if (!run.stop && warm.alive && this.#warm.get(warm.key) === warm) {
      warm.idleTimer = setTimeout(() => void this.kill(warm), warm.idleSeconds * 1000)
      warm.idleTimer.unref()
    }
    return null
  }

  async kill(warm: WarmSession<T>): Promise<void> {
    this.#drop(warm)
    if (warm.run) warm.run.agent.signalledByCorral = true
    terminate(warm.session)
    await warm.session.exited
    // Anything the agent started that outlived it goes too
    warm.session.kill('SIGKILL')
  }

  // A key's process, busy or idle: Stop of a conversation
  async killKey(key: string): Promise<void> {
    const warm = this.#warm.get(key)
    if (warm) await this.kill(warm)
  }

  killAll(): Promise<void[]> {
    return Promise.all([...this.#warm.values()].map(warm => this.kill(warm)))
  }

  #drop(warm: WarmSession<T>): void {
    this.#reserved.delete(warm)
    if (warm.idleTimer) clearTimeout(warm.idleTimer)
    warm.idleTimer = null
    warm.unregisterTools()
    if (this.#warm.get(warm.key) === warm) this.#warm.delete(warm.key)
  }
}
