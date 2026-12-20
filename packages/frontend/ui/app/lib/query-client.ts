import { QueryClient } from '@tanstack/vue-query'
import { HttpError } from './http'

// One query client for every module: each keeps its own keys under it, and
// its own client for the server it talks to (Library: frontend/query-layer).
//
// SSE events keep Factory and Reins caches current, so queries stay fresh
// until an event, mutation or reconnect invalidates them (never refetching
// redundantly on navigation). Queries without SSE (polling, GitHub, Library,
// Stable, setup) set their own `staleTime` and/or `refetchInterval`.
const CACHE_MS = 30 * 60_000
const RETRIES = 2

export const POLL_STALE_MS = 30_000

// Every module's client throws HttpError (or a status-bearing error in tests)
const refused = (error: unknown) => {
  if (error instanceof HttpError) return error.status < 500
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' && status < 500
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Infinity,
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
