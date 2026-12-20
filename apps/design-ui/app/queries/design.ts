import { queryOptions } from '@tanstack/vue-query'
import { defineMutation } from '#layers/ui/app/lib/query'
import { designApi } from './api'
import type { DesignRequest } from './endpoints'
import type { DesignSession, DesignVersion } from './types'

// Design's data, under its own key. Design has no event stream in v1, so what
// changes while you watch (a catalog build, a session's turn and its rebuild) polls.
const designKeys = {
  all: ['design'] as const,
  projects: () => ['design', 'projects'] as const,
  catalog: (project: string) => ['design', 'catalog', project] as const,
  component: (project: string, component: string) => ['design', 'component', project, component] as const,
  sessions: () => ['design', 'sessions'] as const,
  session: (id: string) => ['design', 'session', id] as const
}

const POLL_MS = 2_000

export const designProjectsQuery = () => queryOptions({ queryKey: designKeys.projects(), queryFn: () => designApi.projects(), staleTime: POLL_MS, refetchInterval: 10_000 })
export const designCatalogQuery = (project: string) => queryOptions({ queryKey: designKeys.catalog(project), queryFn: () => designApi.catalog(project), staleTime: 0, refetchInterval: POLL_MS })
export const designComponentQuery = (project: string, component: string) => queryOptions({ queryKey: designKeys.component(project, component), queryFn: () => designApi.component(project, component), staleTime: POLL_MS, refetchInterval: 10_000 })
export const designSessionsQuery = () => queryOptions({ queryKey: designKeys.sessions(), queryFn: () => designApi.sessions(), staleTime: POLL_MS, refetchInterval: 10_000 })
export const designSessionQuery = (id: string) => queryOptions({ queryKey: designKeys.session(id), queryFn: () => designApi.session(id), staleTime: 0, refetchInterval: POLL_MS })

export const rebuildCatalog = defineMutation<unknown, string>({
  mutationFn: project => designApi.rebuild(project),
  invalidates: [designKeys.all]
})
export const startDesignSession = defineMutation<DesignSession, DesignRequest<'POST /sessions'>['body']>({
  mutationFn: body => designApi.startSession(body),
  invalidates: [designKeys.all]
})
export const sendDesignMessage = defineMutation<DesignSession, { id: string, text: string }>({
  mutationFn: ({ id, text }) => designApi.send(id, text),
  invalidates: [designKeys.all]
})
export const sendToFactory = defineMutation<DesignVersion, { id: string, note: string }>({
  mutationFn: ({ id, note }) => designApi.sendToFactory(id, note),
  invalidates: [designKeys.all]
})
