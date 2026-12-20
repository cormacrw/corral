import { RUNNER_PROTOCOL_VERSION } from '@corral/contracts'
import type { RunnerStatus } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'

// Stable's prototype data (D20, `pnpm prototype`): the machines, as the
// service would return them. Factory's fixtures re-export them, so both
// modules show the same machines, and a click in one shows in the other.

// An ISO time `minutes` before the page loaded, so the fixtures always look recent
const loadedAt = Date.now()
const ago = (minutes: number) => new Date(loadedAt - minutes * 60_000).toISOString()

// Machines with login details, legacy runners and the update states.
export const runner: RunnerStatus = {
  runners: [
    {
      host: { platform: 'linux', arch: 'arm64', cpuCount: 8, cpuModel: 'ARM', totalMemory: 16 * 1024 ** 3, freeMemory: 6 * 1024 ** 3, diskFree: 80 * 1024 ** 3, diskTotal: 256 * 1024 ** 3, dataDir: '/data', startedAt: ago(601), load: [2, 1, 1] },
      clis: [{ id: 'claude', version: '2.1', signedIn: true }, { id: 'codex', version: '0.52', signedIn: true }, { id: 'antigravity', version: '1.5', signedIn: false }],
      slotSource: { kind: 'explicit' }, slotsInUseByApp: { factory: 3, reins: 0, library: 0 }, autoUpdate: true,
      commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false, id: 'runner-1', name: 'home-server', online: true, slotsInUse: 3, protocol: RUNNER_PROTOCOL_VERSION, needsUpdate: false, connectedAt: ago(600), lastHeartbeatAt: ago(0), slots: 4, runtimes: [DEFAULT_AGENT_RUNTIME, 'codex'], roles: ['pm', 'developer', 'reviewer', 'design'] },
    { commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false, id: 'runner-2', name: 'macbook', online: false, slotsInUse: 0, protocol: RUNNER_PROTOCOL_VERSION, needsUpdate: false, connectedAt: ago(300), lastHeartbeatAt: ago(42), slots: 2, runtimes: [DEFAULT_AGENT_RUNTIME], roles: ['developer', 'reviewer'] },
    { commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false, id: 'runner-3', name: 'old-mini', online: false, slotsInUse: 0, protocol: RUNNER_PROTOCOL_VERSION - 1, needsUpdate: true, connectedAt: ago(15), lastHeartbeatAt: ago(15), slots: 1, runtimes: [], roles: [] },
    ...['paused', 'behind', 'draining', 'waiting', 'building', 'offline', 'failed'].map((state, i) => ({
      paused: state === 'paused', slotsInUse: state === 'paused' ? 1 : state === 'draining' ? 2 : 0, protocol: RUNNER_PROTOCOL_VERSION, needsUpdate: false, id: `remote-${i}`, name: `gaming-pc-${state}`, online: state !== 'offline',
      commit: '1234567890123456789012345678901234567890',
      serverCommit: '9abcdef0123456789abcdef0123456789abcdef012',
      behind: true,
      draining: ['draining', 'waiting', 'building', 'offline'].includes(state),
      updateRequested: state !== 'paused' && state !== 'behind' && state !== 'failed',
      activeRunCount: state === 'draining' ? 2 : 0,
      updateState: ['failed', 'building'].includes(state) ? state : '',
      updateError: state === 'failed' ? 'Image build failed; old runner taking work' : '',
      connectedAt: ago(60), lastHeartbeatAt: ago(0), slots: 4,
      runtimes: ['codex'], roles: ['developer' as const]
    }))
  ],
  protocol: RUNNER_PROTOCOL_VERSION,
  online: true,
  runnerId: 'runner-1',
  name: 'home-server',
  connectedAt: ago(600),
  lastHeartbeatAt: ago(0)
}
