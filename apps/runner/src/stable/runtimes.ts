import { AGENT_RUNTIMES, RUNTIMES_TAKING_MESSAGES, type AgentRuntime as RuntimeId, type DetectedCli } from '@corral/stable-protocol/runtimes'
import type { AgentRuntime } from './agent-runtime.ts'
import { claudeCodeRuntime } from './claude.ts'
import { codexRuntime } from './codex.ts'
import { antigravityRuntime } from './antigravity.ts'
import type { StableRunnerConfig } from './config.ts'

// This runner's agent runtimes, one adapter per CLI (D15, D18)
export class Runtimes {
  readonly #byId: ReadonlyMap<string, AgentRuntime>
  #available = new Set<RuntimeId>()
  #missed = new Set<RuntimeId>()
  #reuseUntil = 0
  #detection: Promise<DetectedCli[]> | null = null
  #clis: DetectedCli[] = []

  constructor(runtimes: AgentRuntime[]) {
    // Apps send messages to live runs only on these; a runtime with a
    // streaming session takes them
    for (const runtime of runtimes) {
      if ((runtime.spawnSession !== undefined) !== RUNTIMES_TAKING_MESSAGES.includes(runtime.id)) {
        throw new Error(`The ${runtime.id} adapter and RUNTIMES_TAKING_MESSAGES disagree about whether it takes messages`)
      }
    }
    this.#byId = new Map(runtimes.map(runtime => [runtime.id, runtime]))
  }

  // What the run manager starts agents through
  get registry(): ReadonlyMap<string, AgentRuntime> {
    return this.#byId
  }

  get(id: string): AgentRuntime | undefined {
    return this.#byId.get(id)
  }

  // Share an in-flight check. A reconnect can reuse a recent full result,
  // but Settings and the minute poll always ask for a fresh check.
  detect(): Promise<DetectedCli[]> {
    if (this.#detection) return this.#detection
    this.#reuseUntil = 0
    this.#detection = this.#check().finally(() => {
      this.#detection = null
    })
    return this.#detection
  }

  async #check(): Promise<DetectedCli[]> {
    const adapters = [...this.#byId.values()]
    const results = await Promise.all(adapters.map(runtime => runtime.detect()))
    const clis = results.map((result, i) => {
      const id = adapters[i]!.id
      // Count once per actual check, even when Settings and a poll overlap.
      if (result.signedIn) this.#available.add(id)
      else if (result.signedIn === false || this.#missed.has(id)) this.#available.delete(id)
      if (result.signedIn === null) this.#missed.add(id)
      else this.#missed.delete(id)
      return { id: AGENT_RUNTIMES[id], version: result.version, signedIn: result.signedIn === true }
    })
    this.#reuseUntil = clis.every(cli => cli.signedIn) ? Date.now() + CLI_DETECTION_TTL_MS : 0
    this.#clis = clis
    return clis
  }

  // Each CLI's version and login as the last check found them, for the machine's detail
  get clis(): DetectedCli[] {
    return this.#clis
  }

  get available(): RuntimeId[] {
    return [...this.#available]
  }

  async signedIn(refresh = false): Promise<RuntimeId[]> {
    if (refresh || Date.now() >= this.#reuseUntil) await this.detect()
    return this.available
  }
}

const CLI_DETECTION_TTL_MS = 30_000

export function createRuntimes(config: Pick<StableRunnerConfig, 'claudeBin' | 'claudeConfigDir' | 'codexBin' | 'codexHome' | 'antigravityBin' | 'antigravityHome'>): Runtimes {
  return new Runtimes([
    claudeCodeRuntime({ bin: config.claudeBin, configDir: config.claudeConfigDir }),
    codexRuntime({ bin: config.codexBin, home: config.codexHome }),
    antigravityRuntime({ bin: config.antigravityBin, home: config.antigravityHome })
  ])
}
