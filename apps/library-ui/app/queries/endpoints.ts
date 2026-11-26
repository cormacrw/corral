import type { AddLibrarySourceInput, LibraryDashboard, LibraryDashboardWindow, LibraryPage, LibraryPageSummary, LibraryProject, LibrarySearchHit, LibrarySource, LibraryStagedItem, LibraryStatus } from '@corral/contracts'

// Library's endpoints under /api/library (apps/library-svc/src/routes.ts).
// Errors are `{ error: { code } }`, as Factory's are.
export interface LibraryEndpoints {
  'GET /status': { request: undefined, response: LibraryStatus }
  'GET /projects': { request: undefined, response: LibraryProject[] }
  // project: a project's key, null for the top level, undefined for every page
  'GET /pages': { request: { project?: string | null }, response: LibraryPageSummary[] }
  'GET /pages/*': { request: { project: string | null, path: string }, response: LibraryPage }
  // In one project and the top level when given one
  'GET /search': { request: { query: string, project?: string }, response: LibrarySearchHit[] }
  'POST /sources': { request: { body: AddLibrarySourceInput }, response: LibrarySource[] }
  'DELETE /sources/:id': { request: { params: { id: string } }, response: undefined }
  'POST /sync': { request: undefined, response: { syncing: boolean } }
  'GET /items': { request: { status?: LibraryStagedItem['status'] }, response: LibraryStagedItem[] }
  'POST /turns/stop': { request: undefined, response: { stopped: boolean } }
  'GET /dashboard': { request: { days: LibraryDashboardWindow }, response: LibraryDashboard }
}
export type LibraryEndpoint = keyof LibraryEndpoints
export type LibraryRequest<K extends LibraryEndpoint> = LibraryEndpoints[K]['request']
export type LibraryResponse<K extends LibraryEndpoint> = LibraryEndpoints[K]['response']
