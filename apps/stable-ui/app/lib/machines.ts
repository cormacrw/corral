import { AGENT_RUNTIME_IDS, AGENT_RUNTIMES, ROLE_LABELS, type AgentRuntime, type CliId } from '@corral/core'
import type { RunnerInfo, RunnerRole } from '@corral/contracts'
import type { Tone } from '#layers/ui/app/lib/tone'

// How a machine reads (design/settings.md, Runner). Factory shows runners
// too, so it imports these from here rather than keeping its own.

// Runtime names in the UI. Never "Claude Code" (agent-runtime-and-auth.md, branding).
export const CLI_NAMES: Record<CliId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
export const RUNTIME = Object.fromEntries(AGENT_RUNTIME_IDS.map(runtime => [runtime, CLI_NAMES[AGENT_RUNTIMES[runtime]]])) as Record<AgentRuntime, string>
export function runtimeLabel(runtime: string): string {
  return RUNTIME[runtime as AgentRuntime] ?? runtime
}

// A runner turned away for an old protocol needs updating; otherwise it's
// online or offline
const RUNNER_ROLE: Record<RunnerRole, string> = { ...ROLE_LABELS, design: 'Design' }
export function runnerRoles(roles: RunnerRole[]): string {
  return roles.map(r => RUNNER_ROLE[r]).join(', ')
}
export function runnerState(runner: Pick<RunnerInfo, 'online' | 'needsUpdate'>): { label: string, color: Tone } {
  if (runner.needsUpdate) return { label: 'Needs update', color: 'warning' }
  return runner.online ? { label: 'Online', color: 'success' } : { label: 'Offline', color: 'error' }
}

export const gib = (bytes: number) => Number((bytes / 1024 ** 3).toFixed(2))

export function runnerSlots(runner: Pick<RunnerInfo, 'online' | 'slots' | 'slotsInUse'>): string {
  if (runner.online) return `${runner.slotsInUse} of ${runner.slots} slots in use`
  return `${runner.slots} ${runner.slots === 1 ? 'slot' : 'slots'}`
}

// Where the slot count came from. Runners older than resource sizing don't say.
export function runnerSlotSource({ slotSource: source }: Pick<RunnerInfo, 'slotSource'>): string {
  if (source?.kind === 'explicit') return 'Set explicitly by CORRAL_RUNNER_SLOTS'
  if (source?.kind !== 'derived') return 'Slot source unavailable · update runner to report resources'
  return `Derived from ${Number(source.cpus.toFixed(2))} CPUs and ${gib(source.memoryBytes)} GiB memory · ${source.slotCpus} CPUs / ${gib(source.slotMemoryBytes)} GiB per slot`
}

// The card's readings of a host: how full memory and disk are, and the 1-minute
// load against its CPUs. A reading the runner didn't send is left out.
export interface HostGauge { key: 'memory' | 'disk' | 'load', label: string, value: string, percent: number, tone: Tone }
export function hostGauges(host: RunnerInfo['host']): HostGauge[] {
  const gauges: HostGauge[] = []
  const add = (key: HostGauge['key'], label: string, ratio: number, value: string) => {
    const percent = Math.round(Math.min(Math.max(ratio, 0), 1) * 100)
    gauges.push({ key, label, value, percent, tone: percent >= 90 ? 'error' : percent >= 75 ? 'warning' : 'primary' })
  }
  const used = (key: 'memory' | 'disk', label: string, free?: number, total?: number) => {
    if (free === undefined || !total) return
    add(key, label, 1 - free / total, `${Math.round(gib(total - free))} / ${Math.round(gib(total))} GiB`)
  }
  used('memory', 'Memory', host?.freeMemory, host?.totalMemory)
  used('disk', 'Disk', host?.diskFree, host?.diskTotal)
  const load = host?.load?.[0]
  if (load !== undefined && host?.cpuCount) add('load', 'Load', load / host.cpuCount, load.toFixed(2))
  return gauges
}

export const finishing = (runner: RunnerInfo) => Math.max(runner.slotsInUse, runner.activeRunCount ?? 0)

export function uncoveredRoles(target: RunnerInfo, machines: RunnerInfo[]) {
  const available = (r: RunnerInfo) => r.online && !r.draining && !r.paused && !r.toolContractReason && r.runtimes.length > 0
  if (!available(target)) return []
  return target.roles.filter(role => !machines.some(r => r.id !== target.id && available(r) && r.roles.includes(role)))
}
