import { LibraryError } from './client'
import type { LibraryEndpoint, LibraryRequest, LibraryResponse } from './endpoints'

// Library's own client. Library is a separate service: the shell proxies
// /api/library to it (or to the Factory server, which embeds it in the demo).

type Args<K extends LibraryEndpoint> = LibraryRequest<K> extends undefined ? [] : [request: LibraryRequest<K>]

function url(key: LibraryEndpoint, request: Record<string, unknown> | undefined): string {
  const [, pattern] = key.split(' ') as [string, string]
  const params = (request?.params ?? {}) as Record<string, string>
  let path = pattern.replaceAll(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name]!))
  if (key === 'GET /pages/*') path = `/pages/${String(request?.path).split('/').map(encodeURIComponent).join('/')}`
  const query = new URLSearchParams()
  if ((key === 'GET /pages/*' || key === 'GET /pages') && request && 'project' in request && request.project !== undefined) query.set('project', String(request.project ?? ''))
  if (key === 'GET /search') query.set('q', String(request?.query ?? ''))
  if (key === 'GET /search' && request?.project) query.set('project', String(request.project))
  if (key === 'GET /items' && request?.status) query.set('status', String(request.status))
  if (key === 'GET /dashboard') query.set('days', String(request?.days ?? 30))
  const search = query.toString()
  return `/api/library${path}${search ? `?${search}` : ''}`
}

async function call<K extends LibraryEndpoint>(key: K, ...[request]: Args<K>): Promise<LibraryResponse<K>> {
  // The static prototype answers from fixtures instead (app/prototype)
  if (import.meta.prototype) {
    const { mockLibrary } = await import('#layers/library/app/prototype/mock-api')
    return mockLibrary(key, request as LibraryRequest<K>)
  }
  const method = key.split(' ')[0]!
  const body = (request as { body?: unknown } | undefined)?.body
  const res = await fetch(url(key, request as Record<string, unknown> | undefined), {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (res.status === 204) return undefined as LibraryResponse<K>
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    if (res.ok) throw new LibraryError(res.status, null, `Unexpected response (${res.status})`)
  }
  if (!res.ok) {
    const error = (data as { error?: { code?: unknown, issues?: { message?: unknown }[] } } | null)?.error
    const code = typeof error?.code === 'string' ? error.code : null
    const issue = error?.issues?.[0]?.message
    throw new LibraryError(res.status, code, typeof issue === 'string' ? issue : code === 'not_found' ? 'Not found' : `Request failed (${code ?? res.status})`)
  }
  return data as LibraryResponse<K>
}

export const libraryApi = {
  status: () => call('GET /status'),
  projects: () => call('GET /projects'),
  pages: (project?: string | null) => call('GET /pages', project === undefined ? {} : { project }),
  page: (project: string | null, path: string) => call('GET /pages/*', { project, path }),
  search: (query: string, project?: string) => call('GET /search', project ? { query, project } : { query }),
  addSource: (repository: string) => call('POST /sources', { body: { repository } }),
  removeSource: (id: string) => call('DELETE /sources/:id', { params: { id } }),
  sync: () => call('POST /sync'),
  items: (status?: LibraryRequest<'GET /items'>['status']) => call('GET /items', status ? { status } : {}),
  stopTurn: () => call('POST /turns/stop'),
  dashboard: (days: LibraryRequest<'GET /dashboard'>['days']) => call('GET /dashboard', { days })
}
