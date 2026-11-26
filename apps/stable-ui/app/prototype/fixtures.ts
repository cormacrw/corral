import { RUNNER_PROTOCOL_VERSION } from '@corral/contracts'
import type { RunnerStatus } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'

// Stable's prototype data (D20, `pnpm prototype`): the machines, as the
// service would return them. Factory's fixtures re-export them, so both
// modules show the same machines, and a click in one shows in the other.

// An ISO time `minutes` before the page loaded, so the fixtures always look recent
const loadedAt = Date.now()
const ago = (minutes: number) => new Date(loadedAt - minutes * 60_000).toISOString()

// Two runners, one of them offline, and an old one turned away for its
// protocol (design/settings.md, Runner)
export const runner: RunnerStatus = {
  runners: [
    { commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false, id: 'runner-1', name: 'home-server', online: true, slotsInUse: 3, protocol: 2, needsUpdate: false, connectedAt: ago(600), lastHeartbeatAt: ago(0), slots: 4, runtimes: [DEFAULT_AGENT_RUNTIME, 'codex'], roles: ['pm', 'developer', 'reviewer', 'design'] },
    { commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false, id: 'runner-2', name: 'macbook', online: false, slotsInUse: 0, protocol: 2, needsUpdate: false, connectedAt: ago(300), lastHeartbeatAt: ago(42), slots: 2, runtimes: [DEFAULT_AGENT_RUNTIME], roles: ['developer', 'reviewer'] },
    { commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false, id: 'runner-3', name: 'old-mini', online: false, slotsInUse: 0, protocol: 1, needsUpdate: true, connectedAt: ago(15), lastHeartbeatAt: ago(15), slots: 1, runtimes: [], roles: [] },
    ...['behind', 'draining', 'waiting', 'building', 'offline', 'failed'].map((state, i) => ({
      slotsInUse: state === 'draining' ? 2 : 0, protocol: RUNNER_PROTOCOL_VERSION, needsUpdate: false, id: `remote-${i}`, name: `gaming-pc-${state}`, online: state !== 'offline',
      commit: '1234567890123456789012345678901234567890',
      serverCommit: '9abcdef0123456789abcdef0123456789abcdef012',
      behind: true,
      draining: ['draining', 'waiting', 'building', 'offline'].includes(state),
      updateRequested: state !== 'behind' && state !== 'failed',
      activeRunCount: state === 'draining' ? 2 : 0,
      updateState: ['failed', 'building'].includes(state) ? state : '',
      updateError: state === 'failed' ? 'Image build failed; old runner taking work' : '',
      connectedAt: ago(60), lastHeartbeatAt: ago(0), slots: 4,
      runtimes: ['codex'], roles: ['developer' as const]
    }))
  ],
  protocol: 2,
  online: true,
  runnerId: 'runner-1',
  name: 'home-server',
  connectedAt: ago(600),
  lastHeartbeatAt: ago(0)
}
