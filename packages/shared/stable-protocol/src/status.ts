// Machines on the Stable network as apps and the web app see them. Free of
// zod and Node, so the web app can import it (D34).

// How a runner sized its slots: set by hand, or derived from the machine
export type SlotSource = { kind: 'explicit' } | {
  kind: 'derived'
  cpus: number
  memoryBytes: number
  slotCpus: number
  slotMemoryBytes: number
}

// What a runner takes on, sent in its hello. Stable doesn't interpret roles:
// each app decides what its own role names mean (Factory's are in contracts).
export interface RunnerCapacity {
  clis?: import('./runtimes.ts').DetectedCli[] | undefined
  host?: import('./telemetry.ts').RunnerHost | undefined
  // Optional for runners deployed before resource-based sizing
  slotSource?: SlotSource | undefined
  // Most agent runs the machine runs at once, across every app
  slots: number
  // Runtime ids with a signed-in CLI, e.g. 'claude-code', 'codex'
  runtimes: string[]
  roles: string[]
}

export interface RunnerInfo extends RunnerCapacity {
  // Set while the runner's code for this app differs from the app's; it takes
  // no new work for that app until it has updated
  toolContractReason?: string | null
  activeRunCount?: number
  paused?: boolean
  autoUpdate?: boolean | undefined
  slotsInUseByApp?: Record<string, number>
  updateState?: string
  updateError?: string
  commit: string
  // The commit Stable runs, which every runner is expected to run
  serverCommit: string
  behind: boolean
  draining: boolean
  updateRequested: boolean
  id: string
  name: string
  online: boolean
  // Agent runs on this runner right now, out of `slots`, across every app
  slotsInUse: number
  // Of those, the ones other apps hold. An app places its own runs on
  // `slots - slotsInUseElsewhere` and counts its own.
  slotsInUseElsewhere?: number
  // The apps whose code this runner has (Factory, Docs, …)
  apps?: string[]
  // Joined with a join token, rather than the shared runner token
  enrolled?: boolean
  // The protocol its last hello spoke. A runner on another version was turned
  // away (STABLE_CLOSE_CODES.protocol) and needs updating.
  protocol: number
  needsUpdate: boolean
  connectedAt: string
  lastHeartbeatAt: string
}

export interface RunnerStatus {
  runners: RunnerInfo[]
  // The protocol version Stable speaks
  protocol: number
  // Aggregate compatibility fields for the shell: online means any runner
  online: boolean
  runnerId: string | null
  name: string | null
  connectedAt: string | null
  lastHeartbeatAt: string | null
}

// POST /api/stable/join-tokens: a one-time token and the commands that use it
export interface JoinToken {
  token: string
  expiresAt: string
  commands: { docker: string, linux: string }
}

// How long a join token stays usable
export const JOIN_TOKEN_TTL_MS = 60 * 60_000

// How long a runner kept from work may show no update attempt before a human
// hears about it. The host updater's timer ticks every minute.
export const RUNNER_UPDATE_GRACE_MS = 5 * 60_000

// What a human has to look at for this runner, or null. A failed attempt says
// why. A runner kept from work that shows no attempt has nothing updating it:
// code that differs, or a protocol Stable refused, whose runner is offline.
export function runnerUpdateProblem(runner: RunnerInfo, now = Date.now()): string | null {
  if (!runner.behind && !runner.toolContractReason && !runner.needsUpdate) return null
  if (runner.updateState === 'failed') return runner.updateError || 'The host updater failed without saying why.'
  if (runner.updateState || now - Date.parse(runner.connectedAt) <= RUNNER_UPDATE_GRACE_MS) return null
  const fix = 'Check the host updater timer (corral-runner-update), or update it by hand.'
  if (runner.needsUpdate) return `Stable refuses its protocol version (${runner.protocol}), and no update attempt has started. ${fix}`
  if (runner.toolContractReason && runner.online) return `No update attempt since it connected. ${runner.toolContractReason} ${fix}`
  return null
}

export function emptyStatus(protocol: number): RunnerStatus {
  return { runners: [], protocol, online: false, runnerId: null, name: null, connectedAt: null, lastHeartbeatAt: null }
}

// The aggregate fields, from the first online runner
export function summarise(runners: RunnerInfo[], protocol: number): RunnerStatus {
  const first = runners.find(r => r.online)
  return { online: !!first, runnerId: first?.id ?? null, name: first?.name ?? null, connectedAt: first?.connectedAt ?? null, lastHeartbeatAt: first?.lastHeartbeatAt ?? null, protocol, runners }
}
