import type { DesignProject } from '@corral/contracts'
import { cloneMock } from '#layers/ui/app/lib/mock'
import type { DesignEndpoint, DesignRequest, DesignResponse } from '#layers/design/app/queries/endpoints'
import { DesignError } from '#layers/design/app/queries/client'
import { components, projects } from './fixtures'

// The Design API for the static prototype (`pnpm prototype`, D20), answered
// from ./fixtures in memory. Rebuild queues a build that finishes after a few
// seconds, so the polling and the Rebuild rules can be seen working.

const BUILD_MS = 6_000

function project(key: string): DesignProject {
  const found = projects.find(p => p.key === key)
  if (!found) throw new DesignError(404, 'not_found', 'Not found')
  // A build started here finishes once its time is up
  if (found.build && found.build.status !== 'failed' && Date.now() - new Date(found.build.startedAt).getTime() > BUILD_MS && found.build.id.startsWith('mock-')) {
    found.catalog = { ...found.build, status: 'succeeded', finishedAt: new Date().toISOString() }
    found.build = null
  }
  return found
}

type Routes = { [K in DesignEndpoint]: (request: DesignRequest<K>) => DesignResponse<K> }
const routes: Routes = {
  'GET /projects': () => projects.map(p => project(p.key)),
  'GET /projects/:project/catalog': ({ params }) => ({
    project: project(params.project),
    components: components.filter(c => c.project === params.project).map(({ component: c, origin }) => ({
      id: c.id, title: c.title, group: c.group, source: c.source, stories: c.stories.length, origin, openSessions: 0
    }))
  }),
  'POST /projects/:project/builds': ({ params }) => {
    const p = project(params.project)
    if (p.setup !== 'declared') throw new DesignError(409, 'not_set_up', 'The project declares no catalog build')
    const head = p.catalog ?? p.build
    p.build = {
      id: `mock-${Date.now()}`, status: 'building', commit: head?.commit ?? '0000000', commitTitle: head?.commitTitle ?? '', taskRef: null,
      runner: 'home-server', startedAt: new Date().toISOString(), finishedAt: null, error: null, log: null
    }
    return p
  },
  'GET /projects/:project/components/:component': ({ params }) => {
    const found = components.find(c => c.project === params.project && c.component.id === params.component)
    if (!found) throw new DesignError(404, 'not_found', 'Not found')
    return { ...found.component, project: params.project, origin: found.origin, sessions: [] }
  },
  // Sessions belong to the Design sessions screens, not built yet
  'GET /sessions': () => [],
  'POST /sessions': () => {
    throw new DesignError(501, 'not_built', 'Not in the prototype')
  },
  'GET /sessions/:id': () => {
    throw new DesignError(404, 'not_found', 'Not found')
  },
  'POST /sessions/:id/messages': () => {
    throw new DesignError(404, 'not_found', 'Not found')
  },
  'POST /sessions/:id/stop': () => {
    throw new DesignError(404, 'not_found', 'Not found')
  },
  'POST /sessions/:id/versions': () => {
    throw new DesignError(404, 'not_found', 'Not found')
  }
}

export function mockDesign<K extends DesignEndpoint>(key: K, request: DesignRequest<K>): DesignResponse<K> {
  return cloneMock((routes[key] as (request: DesignRequest<K>) => DesignResponse<K>)(cloneMock(request)))
}
