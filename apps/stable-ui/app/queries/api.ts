import { interpolatePath, requestJson } from '#layers/ui/app/lib/http'
import { describeStableError, StableError } from './client'
import type { StableEndpoint, StableRequest, StableResponse } from './endpoints'

// Stable's own client. Stable is a separate service: the shell proxies
// /api/stable to it, and nothing here goes through Factory's `api`.

type Args<K extends StableEndpoint> = StableRequest<K> extends undefined ? [] : [request: StableRequest<K>]

async function call<K extends StableEndpoint>(key: K, ...[request]: Args<K>): Promise<StableResponse<K>> {
  // The static prototype answers from fixtures instead (app/prototype)
  if (import.meta.prototype) {
    const { mockStable } = await import('#layers/stable/app/prototype/mock-api')
    return mockStable(key, request as StableRequest<K>)
  }
  const { params, body } = (request ?? {}) as { params?: Record<string, string>, body?: unknown }
  const [method, pattern] = key.split(' ') as [string, string]
  return requestJson<StableResponse<K>>(`/api/stable${interpolatePath(pattern, params)}`, {
    method,
    body,
    onUnexpected: status => new StableError(status, null, `Unexpected response (${status})`),
    onError: (status, data) => {
      const code = (data as { error?: { code?: unknown } } | null)?.error?.code
      const known = typeof code === 'string' ? code : null
      return new StableError(status, known, describeStableError(status, known))
    }
  })
}

export const stableApi = {
  setPaused: (id: string, paused: boolean) => call(paused ? 'POST /machines/:id/pause' : 'POST /machines/:id/resume', { params: { id } }),
  status: () => call('GET /status'),
  updateRunner: (runnerId: string) => call('POST /runners/:runnerId/update', { params: { runnerId } }),
  forgetRunner: (runnerId: string) => call('DELETE /runners/:runnerId', { params: { runnerId } }),
  createJoinToken: (name?: string) => call('POST /join-tokens', { body: name ? { name } : {} })
}
