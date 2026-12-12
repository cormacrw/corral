import { queryOptions } from '@tanstack/vue-query'
import type { LibraryDashboardWindow, LibraryStagedItem } from '@corral/contracts'
import { defineMutation } from '#layers/ui/app/lib/query'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'
import { libraryApi } from './api'

// Library's data, under its own key so it never meets Factory's. Library has
// no event stream, so what changes while you watch (sources, the librarian's
// turns, staging) polls; TanStack skips the tick while the tab is hidden.
const libraryKeys = {
  all: ['library'] as const,
  projects: () => ['library', 'projects'] as const,
  pages: (project?: string | null) => ['library', 'pages', project === undefined ? '*' : project ?? ''] as const,
  page: (project: string | null, path: string) => ['library', 'page', project ?? '', path] as const,
  search: (query: string, project?: string) => ['library', 'search', project ?? '*', query] as const,
  status: () => ['library', 'status'] as const,
  items: (status?: string) => ['library', 'items', status ?? 'all'] as const,
  dashboard: (days: number) => ['library', 'dashboard', days] as const
}

const POLL_MS = 5_000

export const libraryProjectsQuery = () => queryOptions({ queryKey: libraryKeys.projects(), queryFn: () => libraryApi.projects(), staleTime: POLL_STALE_MS, refetchInterval: 30_000 })
// project: a project's key, null for the top level, undefined for every page
export const libraryPagesQuery = (project?: string | null) => queryOptions({ queryKey: libraryKeys.pages(project), queryFn: () => libraryApi.pages(project), staleTime: POLL_STALE_MS, refetchInterval: 30_000 })
export const libraryPageQuery = (project: string | null, path: string) => queryOptions({ queryKey: libraryKeys.page(project, path), queryFn: () => libraryApi.page(project, path), staleTime: POLL_STALE_MS, refetchInterval: 30_000 })
export const librarySearchQuery = (query: string, project?: string) => queryOptions({ queryKey: libraryKeys.search(query, project), queryFn: () => libraryApi.search(query, project), staleTime: POLL_STALE_MS, enabled: query.trim().length > 0 })
export const libraryStatusQuery = () => queryOptions({ queryKey: libraryKeys.status(), queryFn: () => libraryApi.status(), refetchInterval: POLL_MS, staleTime: 0 })
export const libraryItemsQuery = (status?: LibraryStagedItem['status']) => queryOptions({ queryKey: libraryKeys.items(status), queryFn: () => libraryApi.items(status), staleTime: POLL_MS, refetchInterval: POLL_MS })
export const libraryDashboardQuery = (days: LibraryDashboardWindow) => queryOptions({ queryKey: libraryKeys.dashboard(days), queryFn: () => libraryApi.dashboard(days), staleTime: POLL_STALE_MS, refetchInterval: 30_000 })

export const addLibrarySource = defineMutation<unknown, string>({
  mutationFn: repository => libraryApi.addSource(repository),
  invalidates: [libraryKeys.all]
})
export const removeLibrarySource = defineMutation<unknown, string>({
  mutationFn: id => libraryApi.removeSource(id),
  invalidates: [libraryKeys.all]
})
export const syncLibrary = defineMutation<unknown>({
  mutationFn: () => libraryApi.sync(),
  invalidates: [libraryKeys.status(), libraryKeys.items()]
})
export const stopLibrarian = defineMutation<unknown>({
  mutationFn: () => libraryApi.stopTurn(),
  invalidates: [libraryKeys.status()]
})
