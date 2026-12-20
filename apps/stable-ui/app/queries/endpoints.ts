import type { RunnerInfo, RunnerStatus } from '@corral/contracts'

// Stable's endpoints under /api/stable: what each takes and returns. Errors
// are `{ error: { code } }`, as Factory's are.

interface JoinToken {
  token: string
  expiresAt: string
  // What to run on the new machine, by how it's installed
  commands: { docker: string, linux: string }
}

export interface StableEndpoints {
  'POST /machines/:id/pause': { request: { params: { id: string } }, response: RunnerInfo }
  'POST /machines/:id/resume': { request: { params: { id: string } }, response: RunnerInfo }
  'GET /status': { request: undefined, response: RunnerStatus }
  'POST /runners/:runnerId/update': { request: { params: { runnerId: string } }, response: RunnerInfo }
  // 409 runner_online while the machine is connected
  'DELETE /runners/:runnerId': { request: { params: { runnerId: string } }, response: undefined }
  'POST /join-tokens': { request: { body: { name?: string } }, response: JoinToken }
}
export type StableEndpoint = keyof StableEndpoints
export type StableRequest<K extends StableEndpoint> = StableEndpoints[K]['request']
export type StableResponse<K extends StableEndpoint> = StableEndpoints[K]['response']
