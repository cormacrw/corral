import type { Query, QueryClient, QueryKey } from '@tanstack/vue-query'
import { hashKey, partialMatchKey } from '@tanstack/vue-query'
import { HttpError } from './http'

// Generic TanStack Query primitives shared across every module layer.
export type Update<T> = (current: T | undefined) => T | undefined

export const upsert = <T extends { id: string }>(list: T[], item: T): T[] =>
  list.some(x => x.id === item.id) ? list.map(x => x.id === item.id ? item : x) : [...list, item]

export const merge = <T>(patch: Partial<T>): Update<T> => current => current && { ...current, ...patch }

// Tracks one shared QueryCache subscription per in-flight query so bursts of
// SSE updates never stack listeners, and always unsubscribes on removal or
// settlement (preventing QueryCache listener leaks).
interface PendingWrites {
  updates: Update<unknown>[]
  stop: () => void
}
const pendingWrites = new WeakMap<Query, PendingWrites>()

// The one way to change cached data in place. A fetch already in flight
// started before the change and would overwrite it, so the change is applied
// again to what that fetch returns.
export function writeQuery<T>(client: QueryClient, key: QueryKey, update: Update<T>): void {
  client.setQueryData<T>(key, update)
  const cache = client.getQueryCache()
  const query = cache.find({ queryKey: key, exact: true })
  if (!query || query.state.fetchStatus !== 'fetching') return

  const existing = pendingWrites.get(query)
  if (existing) {
    existing.updates.push(update as Update<unknown>)
    return
  }

  const entry: PendingWrites = {
    updates: [update as Update<unknown>],
    stop: () => {}
  }
  const cleanup = () => {
    pendingWrites.delete(query)
    entry.stop()
  }
  entry.stop = cache.subscribe((event) => {
    if (event.query !== query) return
    if (event.type === 'removed') {
      cleanup()
      return
    }
    if (event.type !== 'updated') return
    const { action } = event
    if (action.type === 'success') {
      // Another write, perhaps an earlier one replaying
      if (action.manual) return
      const queued = entry.updates
      cleanup()
      for (const fn of queued) client.setQueryData(key, fn)
    } else if (action.type === 'error' || query.state.fetchStatus === 'idle') {
      cleanup()
    }
  })
  pendingWrites.set(query, entry)
}

// Marks each query once and refetches the active ones, however many of the
// keys cover it, so overlapping keys never fetch a query twice.
export function invalidateKeys(client: QueryClient, stale: readonly QueryKey[]): Promise<void> {
  if (!stale.length) return Promise.resolve()
  return client.invalidateQueries({ predicate: query => stale.some(key => partialMatchKey(query.queryKey, key)) })
}

// Events arrive in bursts, with pauses inside them. Refetch after a full second
// without an event, so any gap within a one-second burst keeps it together, and
// at the latest after MAX_WAIT_MS so constant traffic can't hold a refetch back
// forever. MAX_WAIT_MS must exceed QUIET_MS: it's what a burst fits inside.
export const QUIET_MS = 1000
export const MAX_WAIT_MS = 2000

export function createInvalidationQueue(client: QueryClient) {
  const pending = new Map<string, QueryKey>()
  let quiet: ReturnType<typeof setTimeout> | null = null
  let deadline: ReturnType<typeof setTimeout> | null = null

  function clear(): void {
    if (quiet) clearTimeout(quiet)
    if (deadline) clearTimeout(deadline)
    quiet = deadline = null
    pending.clear()
  }

  function flush(): void {
    const stale = [...pending.values()]
    clear()
    void invalidateKeys(client, stale)
  }

  return {
    add: (stale: readonly QueryKey[]) => {
      if (!stale.length) return
      for (const key of stale) pending.set(hashKey(key), key)
      if (quiet) clearTimeout(quiet)
      quiet = setTimeout(flush, QUIET_MS)
      deadline ??= setTimeout(flush, MAX_WAIT_MS)
    },
    clear
  }
}

type Stale<TData, TVariables> = readonly QueryKey[] | ((data: TData, variables: TVariables) => readonly QueryKey[])

export interface MutationDefinition<TData, TVariables> {
  mutationFn: (variables: TVariables) => Promise<TData>
  // Puts in the cache what a refetch can't get, before anything is invalidated
  write?: (client: QueryClient, data: TData, variables: TVariables) => void
  // Either fixed keys, or keys that depend on the result
  invalidates: Stale<TData, TVariables>
  // The same, without holding up the caller: data the screen isn't waiting on
  refreshes?: Stale<TData, TVariables>
  // Refetched before the caller hears of a 409: the server refused because
  // what the human saw had changed
  onConflict?: (variables: TVariables) => readonly QueryKey[]
  // Always refetched on any failure (e.g. rolling back optimistic removal)
  onErrorInvalidates?: (variables: TVariables) => readonly QueryKey[]
}

// Options for useMutation. A mutation says what it changes; nothing reloads by
// hand. Invalidation runs only on success, and `invalidates` waits for the
// refetch, so a caller's pending state ends once the screen is current. A
// failure rejects mutateAsync and sets `error`.
export function defineMutation<TData, TVariables = void>({ mutationFn, write, invalidates, refreshes = [], onConflict, onErrorInvalidates }: MutationDefinition<TData, TVariables>) {
  const stale = (keys: Stale<TData, TVariables>, data: TData, variables: TVariables) => typeof keys === 'function' ? keys(data, variables) : keys
  return {
    mutationFn,
    onSuccess: (data: TData, variables: TVariables, _result: unknown, { client }: { client: QueryClient }) => {
      write?.(client, data, variables)
      void invalidateKeys(client, stale(refreshes, data, variables))
      return invalidateKeys(client, stale(invalidates, data, variables))
    },
    onError: (error: Error, variables: TVariables, _result: unknown, { client }: { client: QueryClient }) => {
      if (onErrorInvalidates) return invalidateKeys(client, onErrorInvalidates(variables))
      if (onConflict && error instanceof HttpError && error.status === 409) return invalidateKeys(client, onConflict(variables))
      return undefined
    }
  }
}
