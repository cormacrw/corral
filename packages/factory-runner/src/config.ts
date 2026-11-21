import { RUNNER_ROLES, type RunnerRole } from '@corral/contracts'
import { gitAuthorWarning, loadStableRunnerConfig, type GitAuthor, type StableRunnerConfig } from '@corral/stable-runner/config'
import type { Resources } from '@corral/stable-runner/resources'

export { gitAuthorWarning, type GitAuthor }

// Factory's runner settings, on top of every Stable runner's (D34)
export interface RunnerConfig extends StableRunnerConfig {
  // The Factory roles this runner takes runs for; 'design' is a design task's
  // developer. Unset takes every role.
  roles: RunnerRole[]
  // How long a PM session's `claude` process stays alive after a turn, so the
  // next message skips startup (D9). 0 starts a new process for every turn.
  pmWarmSeconds: number
  // The small Claude model for Plan session titles, Inbox messages and PR guides (COR-40)
  smallModel: string
}

// Commits a runner makes on its own (WIP saves, integration candidates) when
// no identity is configured
export const FALLBACK_COMMITTER: GitAuthor = { name: 'Corral', email: 'corral@localhost' }

export function loadConfig(env: NodeJS.ProcessEnv = process.env, resources?: Resources): RunnerConfig {
  const base = loadStableRunnerConfig(env, resources)
  return {
    ...base,
    roles: factoryRoles(base.roles, env.CORRAL_RUNNER_ROLES),
    pmWarmSeconds: parseSeconds(env.CORRAL_PM_WARM_SECONDS, 300),
    smallModel: env.CORRAL_TITLE_MODEL || 'haiku'
  }
}

function parseSeconds(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 0) {
    throw new Error(`CORRAL_PM_WARM_SECONDS must be a whole number of seconds, got "${value}"`)
  }
  return seconds
}

function factoryRoles(roles: string[] | null, raw: string | undefined): RunnerRole[] {
  if (roles === null) return [...RUNNER_ROLES]
  const unknown = roles.filter(r => !(RUNNER_ROLES as readonly string[]).includes(r))
  if (unknown.length || !roles.length) {
    throw new Error(`CORRAL_RUNNER_ROLES must list roles from ${RUNNER_ROLES.join(', ')}, got "${raw}"`)
  }
  return roles as RunnerRole[]
}
