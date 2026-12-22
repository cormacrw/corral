import { queryOptions, type QueryClient } from '@tanstack/vue-query'
import type { DesignCatalog, DesignProject, DesignSession, DesignSessionSummary, DesignVersion } from '@corral/contracts'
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
  component: (project: string, component: string) => ['design', 'component', project, component] as const,
  sessions: () => ['design', 'sessions'] as const,
  session: (id: string) => ['design', 'session', id] as const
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

// A session's turn is queued, running or rebuilding its preview: poll every
// 2 s until it settles (the live transcript comes with it), and not at all
// while idle. An idle session changes only when this tab sends to it, and
// those mutations write or invalidate the cache themselves.
export const isSessionActive = (session: Pick<DesignSessionSummary, 'status'>) => session.status !== 'idle'
export const sessionInterval = (session: DesignSession | undefined) => session && isSessionActive(session) ? BUILD_POLL_MS : false
export const sessionsInterval = (sessions: DesignSessionSummary[] | undefined) => sessions?.some(isSessionActive) ? BUILD_POLL_MS : false

export const designSessionsQuery = () => queryOptions({
  queryKey: designKeys.sessions(),
  queryFn: () => designApi.sessions(),
  staleTime: POLL_STALE_MS,
  refetchInterval: query => sessionsInterval(query.state.data)
})
export const designSessionQuery = (id: string) => queryOptions({
  queryKey: designKeys.session(id),
  queryFn: () => designApi.session(id),
  staleTime: POLL_STALE_MS,
  refetchInterval: query => sessionInterval(query.state.data)
})

const writeSession = (client: QueryClient, session: DesignSession) => {
  client.setQueryData(designKeys.session(session.id), session)
}

export const startDesignSession = defineMutation<DesignSession, { project: string, componentId: string | null, message: string }>({
  mutationFn: body => designApi.startSession(body),
  write: writeSession,
  invalidates: [designKeys.all]
})
export const sendDesignMessage = defineMutation<DesignSession, { id: string, text: string }>({
  mutationFn: ({ id, text }) => designApi.sendMessage(id, text),
  write: writeSession,
  invalidates: [designKeys.all]
})
export const stopDesignSession = defineMutation<DesignSession, string>({
  mutationFn: id => designApi.stopSession(id),
  write: writeSession,
  invalidates: [designKeys.all]
})

// Freezes the session's preview as its next version and opens a Plan
// session in Chat (D41). The session, its component and the lists all
// change, so everything under Design refetches.
export const sendDesignVersion = defineMutation<DesignVersion, { id: string, note: string }>({
  mutationFn: ({ id, note }) => designApi.sendVersion(id, note),
  invalidates: [designKeys.all]
})

export const rebuildCatalog = defineMutation<DesignProject, string>({
  mutationFn: project => designApi.rebuild(project),
  invalidates: [designKeys.all]
})
