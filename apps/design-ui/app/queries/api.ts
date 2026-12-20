import { interpolatePath, requestJson } from '#layers/ui/app/lib/http'
import { DesignError } from './client'
import type { DesignEndpoint, DesignRequest, DesignResponse } from './endpoints'

// Design's own client. Design is a separate service: the shell proxies
// /api/design to it (D41).

type Args<K extends DesignEndpoint> = DesignRequest<K> extends undefined ? [] : [request: DesignRequest<K>]

async function call<K extends DesignEndpoint>(key: K, ...[request]: Args<K>): Promise<DesignResponse<K>> {
  // The static prototype answers from fixtures instead (app/prototype)
  if (import.meta.prototype) {
    const { mockDesign } = await import('#layers/design/app/prototype/mock-api')
    return mockDesign(key, request as DesignRequest<K>)
  }
  const [method, pattern] = key.split(' ') as [string, string]
  const req = request as { params?: Record<string, string>, body?: unknown } | undefined
  return requestJson<DesignResponse<K>>(`/api/design${interpolatePath(pattern, req?.params)}`, {
    method,
    body: req?.body,
    onUnexpected: status => new DesignError(status, null, `Unexpected response (${status})`),
    onError: (status, data) => {
      const code = (data as { error?: { code?: unknown } } | null)?.error?.code
      return new DesignError(status, typeof code === 'string' ? code : null, code === 'not_found' ? 'Not found' : `Request failed (${typeof code === 'string' ? code : status})`)
    }
  })
}

export const designApi = {
  projects: () => call('GET /projects'),
  catalog: (project: string) => call('GET /projects/:project/catalog', { params: { project } }),
  rebuild: (project: string) => call('POST /projects/:project/builds', { params: { project } }),
  component: (project: string, component: string) => call('GET /projects/:project/components/:component', { params: { project, component } }),
  sessions: () => call('GET /sessions'),
  startSession: (body: DesignRequest<'POST /sessions'>['body']) => call('POST /sessions', { body }),
  session: (id: string) => call('GET /sessions/:id', { params: { id } }),
  send: (id: string, text: string) => call('POST /sessions/:id/messages', { params: { id }, body: { text } }),
  sendToFactory: (id: string, note: string) => call('POST /sessions/:id/versions', { params: { id }, body: { note } })
}
