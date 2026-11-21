import { queryOptions, type QueryClient } from '@tanstack/vue-query'
import type { LibraryDashboardWindow, LibraryStagedItem } from '@corral/contracts'
import { libraryApi } from './api'

// Library's data, under its own key so it never meets Factory's. Library has
// no event stream, so what changes while you watch (sources, the librarian's
// turns, staging) polls; TanStack skips the tick while the tab is hidden.
export const libraryKeys = {
  all: ['library'] as const,
  pages: () => ['library', 'pages'] as const,
  page: (path: string) => ['library', 'page', path] as const,
  search: (query: string) => ['library', 'search', query] as const,
  status: () => ['library', 'status'] as const,
  items: (status?: string) => ['library', 'items', status ?? 'all'] as const,
  dashboard: (days: number) => ['library', 'dashboard', days] as const
}

export const POLL_MS = 5_000

export const libraryPagesQuery = () => queryOptions({ queryKey: libraryKeys.pages(), queryFn: () => libraryApi.pages(), refetchInterval: 30_000 })
export const libraryPageQuery = (path: string) => queryOptions({ queryKey: libraryKeys.page(path), queryFn: () => libraryApi.page(path), refetchInterval: 30_000 })
export const librarySearchQuery = (query: string) => queryOptions({ queryKey: libraryKeys.search(query), queryFn: () => libraryApi.search(query), enabled: query.trim().length > 0 })
export const libraryStatusQuery = () => queryOptions({ queryKey: libraryKeys.status(), queryFn: () => libraryApi.status(), refetchInterval: POLL_MS, staleTime: 0 })
export const libraryItemsQuery = (status?: LibraryStagedItem['status']) => queryOptions({ queryKey: libraryKeys.items(status), queryFn: () => libraryApi.items(status), refetchInterval: POLL_MS })
export const libraryDashboardQuery = (days: LibraryDashboardWindow) => queryOptions({ queryKey: libraryKeys.dashboard(days), queryFn: () => libraryApi.dashboard(days), refetchInterval: 30_000 })

const refresh = (client: QueryClient) => client.invalidateQueries({ queryKey: libraryKeys.all })

export const addLibrarySource = (client: QueryClient) => ({
  mutationFn: (repository: string) => libraryApi.addSource(repository),
  onSuccess: () => refresh(client)
})
export const removeLibrarySource = (client: QueryClient) => ({
  mutationFn: (id: string) => libraryApi.removeSource(id),
  onSuccess: () => refresh(client)
})
export const syncLibrary = (client: QueryClient) => ({
  mutationFn: () => libraryApi.sync(),
  onSuccess: () => refresh(client)
})
export const stopLibrarian = (client: QueryClient) => ({
  mutationFn: () => libraryApi.stopTurn(),
  onSuccess: () => refresh(client)
})
