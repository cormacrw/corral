import { queryOptions } from '@tanstack/vue-query'
import type { DesignCatalog, DesignProject } from '@corral/contracts'
import { defineMutation } from '#layers/ui/app/lib/query'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'
import { designApi } from './api'

// Design's data, under its own key so it never meets Factory's. Design has no
// event stream, so a catalog build polls every 2 s while it is queued or
// running, and otherwise slowly; TanStack skips the tick while the tab is hidden.
export const designKeys = {
  all: ['design'] as const,
  projects: () => ['design', 'projects'] as const,
  catalog: (project: string) => ['design', 'catalog', project] as const,
  component: (project: string, component: string) => ['design', 'component', project, component] as const
}

export const BUILD_POLL_MS = 2_000
const IDLE_POLL_MS = 30_000

// A build is in flight: the catalog it ends in is about to change
export const isBuilding = (project: Pick<DesignProject, 'build'>) => project.build?.status === 'queued' || project.build?.status === 'building'

export const projectsInterval = (projects: DesignProject[] | undefined) => projects?.some(isBuilding) ? BUILD_POLL_MS : IDLE_POLL_MS
export const catalogInterval = (catalog: DesignCatalog | undefined) => catalog && isBuilding(catalog.project) ? BUILD_POLL_MS : IDLE_POLL_MS

export const designProjectsQuery = () => queryOptions({
  queryKey: designKeys.projects(),
  queryFn: () => designApi.projects(),
  staleTime: POLL_STALE_MS,
  refetchInterval: query => projectsInterval(query.state.data)
})
export const designCatalogQuery = (project: string) => queryOptions({
  queryKey: designKeys.catalog(project),
  queryFn: () => designApi.catalog(project),
  staleTime: POLL_STALE_MS,
  refetchInterval: query => catalogInterval(query.state.data)
})
export const designComponentQuery = (project: string, component: string) => queryOptions({
  queryKey: designKeys.component(project, component),
  queryFn: () => designApi.component(project, component),
  staleTime: POLL_STALE_MS,
  refetchInterval: IDLE_POLL_MS
})

export const rebuildCatalog = defineMutation<DesignProject, string>({
  mutationFn: project => designApi.rebuild(project),
  invalidates: [designKeys.all]
})
