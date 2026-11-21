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
  const { params = {}, body } = (request ?? {}) as { params?: Record<string, string>, body?: unknown }
  const [method, pattern] = key.split(' ') as [string, string]
  const path = pattern.replaceAll(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name]!))
  const res = await fetch(`/api/stable${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (res.status === 204) return undefined as StableResponse<K>
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // A page from something in front of the service, such as a proxy
    if (res.ok) throw new StableError(res.status, null, `Unexpected response (${res.status})`)
  }
  if (!res.ok) {
    const code = (data as { error?: { code?: unknown } } | null)?.error?.code
    const known = typeof code === 'string' ? code : null
    throw new StableError(res.status, known, describeStableError(res.status, known))
  }
  return data as StableResponse<K>
}

export const stableApi = {
  status: () => call('GET /status'),
  updateRunner: (runnerId: string) => call('POST /runners/:runnerId/update', { params: { runnerId } }),
  forgetRunner: (runnerId: string) => call('DELETE /runners/:runnerId', { params: { runnerId } }),
  createJoinToken: (name?: string) => call('POST /join-tokens', { body: name ? { name } : {} })
}
