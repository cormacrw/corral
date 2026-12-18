import { availableParallelism, homedir, hostname, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import type { SlotSource } from '@corral/stable-protocol/status'
import type { Resources } from './resources.ts'

// What every runner on the Stable network has, whichever apps' code it runs
// (D34). Everything environment-specific comes from env vars (D12); the
// defaults are for local development only, and the images set every value.
export interface StableRunnerConfig {
  // The Stable service this runner dials (D1). CORRAL_STABLE_URL, or for
  // runners set up before Stable, CORRAL_SERVER_URL.
  stableUrl: URL
  // The shared runner token (D25), if this network uses one
  runnerToken: string | undefined
  // A one-time join token from Stable's "Add machine"; swapped for this
  // machine's own credential on first connect
  joinToken: string | undefined
  // Holds the runner's identity, credential and every app's working files
  dataDir: string
  // Shown in the UI, e.g. "home-server"
  name: string
  // Most agent runs this machine runs at once, across every app
  slots: number
  slotSource: SlotSource
  // The roles it takes, as each app names them (CORRAL_RUNNER_ROLES); unset
  // takes every role its apps have
  roles: string[] | null
  // The agent CLI binaries and their own config folders, where their logins
  // and user skills live (agent-runtime-and-auth.md rule 4)
  claudeBin: string
  claudeConfigDir: string
  codexBin: string
  codexHome: string
  // agy has no setting for its folder; it follows HOME
  antigravityBin: string
  antigravityHome: string
  // Author and committer of agent commits. No default (D12): unset leaves the
  // identity to whatever the agent's git finds
  gitAuthor: GitAuthor | null
  // The commit this runner was built from, compared with Stable's
  buildSha: string
  // Drain and ask the host updater as soon as Stable runs a newer commit
  autoUpdate: boolean
}

export interface GitAuthor {
  name: string
  email: string
}

export function loadStableRunnerConfig(env: NodeJS.ProcessEnv = process.env, resources: Resources = { cpus: availableParallelism(), memoryBytes: totalmem() }): StableRunnerConfig {
  const home = env.HOME || homedir()
  return {
    stableUrl: parseUrl(env.CORRAL_STABLE_URL || env.CORRAL_SERVER_URL || 'http://127.0.0.1:4100'),
    runnerToken: env.CORRAL_RUNNER_TOKEN || undefined,
    joinToken: env.CORRAL_JOIN_TOKEN || undefined,
    dataDir: resolve(env.CORRAL_RUNNER_DATA_DIR || join(home, '.corral', 'runner')),
    name: env.CORRAL_RUNNER_NAME || hostname(),
    ...slotCapacity(env, resources),
    roles: parseList(env.CORRAL_RUNNER_ROLES),
    claudeBin: env.CORRAL_CLAUDE_BIN || 'claude',
    claudeConfigDir: env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    codexBin: env.CORRAL_CODEX_BIN || 'codex',
    codexHome: env.CODEX_HOME || join(home, '.codex'),
    antigravityBin: env.CORRAL_ANTIGRAVITY_BIN || 'agy',
    antigravityHome: join(home, '.gemini', 'antigravity-cli'),
    gitAuthor: env.CORRAL_GIT_AUTHOR_NAME && env.CORRAL_GIT_AUTHOR_EMAIL
      ? { name: env.CORRAL_GIT_AUTHOR_NAME, email: env.CORRAL_GIT_AUTHOR_EMAIL }
      : null,
    buildSha: env.CORRAL_BUILD_SHA || 'development',
    autoUpdate: env.CORRAL_RUNNER_AUTO_UPDATE === 'true'
  }
}

// Logged at startup when no identity is configured
export function gitAuthorWarning(config: Pick<StableRunnerConfig, 'gitAuthor'>): string | null {
  if (config.gitAuthor) return null
  return 'CORRAL_GIT_AUTHOR_NAME and CORRAL_GIT_AUTHOR_EMAIL are not both set: agent commits will have an unpredictable author'
}

// A comma-separated list, e.g. "developer,reviewer"; unset or blank is null
function parseList(value: string | undefined): string[] | null {
  if (value === undefined || value.trim() === '') return null
  return [...new Set(value.split(',').map(r => r.trim()).filter(Boolean))]
}

function parseUrl(value: string): URL {
  if (!URL.canParse(value)) {
    throw new Error(`CORRAL_STABLE_URL must be a URL, got "${value}"`)
  }
  return new URL(value)
}

function parseSlots(value: string): number {
  const slots = Number(value)
  if (!Number.isInteger(slots) || slots < 1) {
    throw new Error(`CORRAL_RUNNER_SLOTS must be a whole number of at least 1, got "${value}"`)
  }
  return slots
}

export function slotCapacity(env: NodeJS.ProcessEnv, resources: Resources): { slots: number, slotSource: SlotSource } {
  if (env.CORRAL_RUNNER_SLOTS) return { slots: parseSlots(env.CORRAL_RUNNER_SLOTS), slotSource: { kind: 'explicit' } }
  const slotCpus = Number(env.CORRAL_SLOT_CPUS || '2')
  if (!Number.isFinite(slotCpus) || slotCpus <= 0) throw new Error('CORRAL_SLOT_CPUS must be a positive number')
  const memory = (env.CORRAL_SLOT_MEMORY || '2.5g').match(/^(\d+(?:\.\d+)?)\s*([bkmgt]?)b?$/i)
  const slotMemoryBytes = memory ? Number(memory[1]) * 1024 ** Math.max(0, 'bkmgt'.indexOf(memory[2]!.toLowerCase())) : NaN
  if (!Number.isFinite(slotMemoryBytes) || slotMemoryBytes <= 0) throw new Error('CORRAL_SLOT_MEMORY must be a positive size, e.g. 2.5g or 512m')
  return {
    slots: Math.max(1, Math.floor(Math.min(resources.cpus / slotCpus, resources.memoryBytes / slotMemoryBytes))),
    slotSource: { kind: 'derived', ...resources, slotCpus, slotMemoryBytes }
  }
}
