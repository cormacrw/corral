import { QueryClient } from '@tanstack/vue-query'

// One query client for every module: each keeps its own keys under it, and
// its own client for the server it talks to (.corral/wiki/query-layer.md).
//
// Factory's live events keep its cache current, so a revisit shows cached
// data at once and refetches behind it. Skeletons depend on `isPending` only,
// which stays false for a query with data, so a background refetch never
// shows loading. A module without events polls with `refetchInterval`.
const STALE_MS = 30_000
const CACHE_MS = 30 * 60_000
const RETRIES = 2

// Every module's client throws errors carrying the HTTP status
const refused = (error: unknown) => typeof (error as { status?: unknown } | null)?.status === 'number' && (error as { status: number }).status < 500

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_MS,
        gcTime: CACHE_MS,
        // Each module's client decides where a request goes: the prototype has
        // fixtures and no network, and must not pause as if it were offline
        networkMode: 'always',
        refetchOnReconnect: false,
        // Events keep the cache current. The stream is what can go wrong on
        // return, so the stream checks that instead of refetching everything.
        refetchOnWindowFocus: false,
        // Data is always replaced whole, so tracking inside it does nothing
        shallow: true,
        // A 4xx is an answer; repeating it won't change it
        retry: (failures, error) => failures < RETRIES && !refused(error)
      },
      mutations: { networkMode: 'always', shallow: true }
    }
  })
}
