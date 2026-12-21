import { FACTORY_ROLES, type AgentRole, type CliId } from '@corral/core'

// Runners as the server and the web app see them, from Stable (D34), with
// Factory's own role names. Free of zod: the web app imports it through /client.
import type * as Stable from '@corral/stable-protocol/status'

export type { SlotSource } from '@corral/stable-protocol/status'
export { RUNNER_UPDATE_GRACE_MS, runnerUpdateProblem } from '@corral/stable-protocol/status'

// Stable doesn't read roles; Factory's runners take Factory's (the runner
// refuses to start with any other, factory-runner config.ts)
export type RunnerCapacity = Omit<Stable.RunnerCapacity, 'roles'> & { roles: RunnerRole[] }
export type RunnerInfo = Omit<Stable.RunnerInfo, 'roles'> & { roles: RunnerRole[] }
export type RunnerStatus = Omit<Stable.RunnerStatus, 'runners'> & { runners: RunnerInfo[] }

// The roles Factory's runners take: which runs Stable may place on them. A
// runner says them in its hello (CORRAL_RUNNER_ROLES); design runs are
// designer runs on design tasks (D23), taken only with 'design'.
export type RunnerRole = Exclude<AgentRole, 'librarian'> | 'design'
export const RUNNER_ROLES: readonly RunnerRole[] = [...FACTORY_ROLES.filter(role => role !== 'designer'), 'design']

export function runnerRoleFor(role: AgentRole): RunnerRole {
  if (role === 'librarian') return 'pm'
  return role === 'designer' ? 'design' : role
}

// CLIs sign in inside the runner container (D12, D18); Corral never sees the credentials
const inRunner = (command: string) => `docker exec -it corral-runner ${command}`
export const GH_LOGIN_COMMAND = inRunner('gh auth login')
const CLI_LOGINS: Record<CliId, string> = { claude: 'claude', codex: 'codex login --device-auth', antigravity: 'agy login --no-browser' }
export function cliLoginCommand(id: CliId): string {
  return inRunner(CLI_LOGINS[id])
}

// A runner's id in the Inbox, kept stable so the row survives reconnects
export const runnerItemId = (runnerId: string) => `runner-${runnerId}`
