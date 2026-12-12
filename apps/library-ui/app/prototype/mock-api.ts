import { cloneMock } from '#layers/ui/app/lib/mock'
import type { LibraryEndpoint, LibraryRequest, LibraryResponse } from '#layers/library/app/queries/endpoints'
import { LibraryError } from '#layers/library/app/queries/client'
import { dashboard, items, pages, projects, status } from './fixtures'

// The Library API for the static prototype (`pnpm prototype`, D20), answered
// from ./fixtures in memory

const summary = ({ sections: _sections, items: _items, revisions: _revisions, ...page }: typeof pages[number]) => page

type Routes = { [K in LibraryEndpoint]: (request: LibraryRequest<K>) => LibraryResponse<K> }
const routes: Routes = {
  'GET /status': () => status,
  'GET /projects': () => projects,
  'GET /pages': ({ project }) => pages.filter(page => project === undefined || page.project === project).map(summary),
  'GET /pages/*': ({ project, path }) => pages.find(page => page.project === project && page.path === path) ?? (() => {
    throw new LibraryError(404, 'not_found', 'Not found')
  })(),
  'GET /search': ({ query, project }) => pages
    .filter(page => !project || page.project === project || page.project === null)
    .filter(page => `${page.title} ${page.summary} ${page.sections.map(s => s.body).join(' ')}`.toLowerCase().includes(query.toLowerCase()))
    .map(page => ({ project: page.project, path: page.path, title: page.title, summary: page.summary, rank: 0.1 })),
  'POST /sources': () => status.sources,
  'DELETE /sources/:id': ({ params }) => {
    status.sources = status.sources.filter(source => source.id !== params.id)
  },
  'POST /sync': () => ({ syncing: true }),
  'GET /items': ({ status: wanted }) => items.filter(item => !wanted || item.status === wanted),
  'POST /turns/stop': () => ({ stopped: false }),
  'GET /dashboard': ({ days }) => ({ ...dashboard, days })
}

export function mockLibrary<K extends LibraryEndpoint>(key: K, request: LibraryRequest<K>): LibraryResponse<K> {
  return cloneMock((routes[key] as (request: LibraryRequest<K>) => LibraryResponse<K>)(cloneMock(request)))
}
