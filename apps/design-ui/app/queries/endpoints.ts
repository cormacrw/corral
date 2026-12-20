import type { DesignCatalog, DesignComponent, DesignProject, DesignSession, DesignSessionSummary, DesignVersion } from './types'

// Design's endpoints under /api/design (D41). Errors are `{ error: { code } }`.
interface DesignEndpoints {
  'GET /projects': { request: undefined, response: DesignProject[] }
  'GET /projects/:project/catalog': { request: { params: { project: string } }, response: DesignCatalog }
  // Rebuild: starts a catalog build of the default branch by hand
  'POST /projects/:project/builds': { request: { params: { project: string } }, response: DesignProject }
  'GET /projects/:project/components/:component': { request: { params: { project: string, component: string } }, response: DesignComponent }
  'GET /sessions': { request: undefined, response: DesignSessionSummary[] }
  'POST /sessions': { request: { body: { project: string, componentId: string | null, message: string } }, response: DesignSession }
  'GET /sessions/:id': { request: { params: { id: string } }, response: DesignSession }
  'POST /sessions/:id/messages': { request: { params: { id: string }, body: { text: string } }, response: DesignSession }
  // Send to Factory: freezes the next version and opens its Plan session
  'POST /sessions/:id/versions': { request: { params: { id: string }, body: { note: string } }, response: DesignVersion }
}
export type DesignEndpoint = keyof DesignEndpoints
export type DesignRequest<K extends DesignEndpoint> = DesignEndpoints[K]['request']
export type DesignResponse<K extends DesignEndpoint> = DesignEndpoints[K]['response']
