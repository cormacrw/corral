import { cloneMock } from '#layers/ui/app/lib/mock'
import type { StableEndpoint, StableEndpoints, StableRequest, StableResponse } from '#layers/stable/app/queries/endpoints'
import { StableError, describeStableError } from '#layers/stable/app/queries/client'
import { runner as status } from './fixtures'

// The Stable API for the static prototype (`pnpm prototype`, D20), answered
// from ./fixtures in memory. Writes change them for the session; reload
// resets everything. A join token "connects" a new machine a few seconds
// later, so Add machine shows one arriving.

function refuse(status: number, code: string): never {
  throw new StableError(status, code, describeStableError(status, code))
}

function machine(id: string) {
  return status.runners.find(r => r.id === id) ?? refuse(404, 'not_found')
}

let joined = 0
const JOIN_MS = 4_000

type Routes = { [K in StableEndpoint]: (request: StableEndpoints[K]['request']) => StableResponse<K> }
const routes: Routes = {
  'POST /machines/:id/pause': ({ params }) => Object.assign(machine(params.id), { paused: true }),
  'POST /machines/:id/resume': ({ params }) => Object.assign(machine(params.id), { paused: false }),
  'GET /status': () => status,
  'POST /runners/:runnerId/update': ({ params }) => {
    const runner = machine(params.runnerId)
    if (!runner.online) refuse(503, 'runner_offline')
    Object.assign(runner, { draining: true, updateRequested: true, updateState: '' })
    return runner
  },
  'DELETE /runners/:runnerId': ({ params }) => {
    if (machine(params.runnerId).online) refuse(409, 'runner_online')
    status.runners = status.runners.filter(r => r.id !== params.runnerId)
  },
  'POST /join-tokens': ({ body }) => {
    const name = body.name?.trim() || `new-machine-${++joined}`
    const token = `stable_join_${Math.random().toString(36).slice(2, 14)}`
    setTimeout(() => {
      const now = new Date().toISOString()
      status.runners.push({
        id: `joined-${token.slice(-6)}`, name, online: true, slots: 2, slotsInUse: 0, protocol: status.protocol, needsUpdate: false,
        connectedAt: now, lastHeartbeatAt: now, runtimes: [], roles: ['developer', 'reviewer'],
        commit: 'prototype', serverCommit: 'prototype', behind: false, draining: false, updateRequested: false
      })
    }, JOIN_MS)
    return {
      token,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      commands: {
        docker: `scripts/deploy/join.sh --url http://home-server.example.ts.net:4200 --token ${token}`,
        linux: `git clone https://github.com/cormacrw/corral.git ~/corral && cd ~/corral && scripts/deploy/join.sh --url http://home-server.example.ts.net:4200 --token ${token}`
      }
    }
  }
}

// Answers one call as the service would, copied both ways as if over the wire
export async function mockStable<K extends StableEndpoint>(key: K, request?: StableRequest<K>): Promise<StableResponse<K>> {
  const handle = routes[key] as (request: StableRequest<K>) => StableResponse<K>
  return cloneMock(handle(cloneMock(request) as StableRequest<K>))
}
