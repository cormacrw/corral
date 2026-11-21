import { queryOptions, type QueryClient } from '@tanstack/vue-query'
import type { RunnerStatus } from '@corral/contracts'
import { stableApi } from './api'

// Stable's data, under its own key so it never meets Factory's. Stable has no
// event stream yet, so the status polls; TanStack skips the tick while the
// tab is hidden. Adding a machine polls faster until it shows up.
export const stableKeys = {
  all: ['stable'] as const,
  status: () => ['stable', 'status'] as const
}

export const POLL_MS = 5_000
export const JOINING_POLL_MS = 2_000

export const stableStatusQuery = (refetchInterval = POLL_MS) => queryOptions({
  queryKey: stableKeys.status(),
  queryFn: () => stableApi.status(),
  refetchInterval,
  staleTime: 0
})

const refresh = (client: QueryClient) => client.invalidateQueries({ queryKey: stableKeys.status() })

// Asks the machine to update once its runs drain (D25)
export const updateMachine = (client: QueryClient) => ({
  mutationFn: (runnerId: string) => stableApi.updateRunner(runnerId),
  onSuccess: () => refresh(client)
})

// Forgets an offline machine. It drops out of the list at once; a refusal
// (it came back online meanwhile) refetches, so the list shows why.
export const forgetMachine = (client: QueryClient) => ({
  mutationFn: (runnerId: string) => stableApi.forgetRunner(runnerId),
  onSuccess: (_: unknown, runnerId: string) => {
    client.setQueryData<RunnerStatus>(stableKeys.status(), status => status && { ...status, runners: status.runners.filter(r => r.id !== runnerId) })
    return refresh(client)
  },
  onError: () => refresh(client)
})

// A one-time token for a new machine, with the commands that use it
export const createJoinToken = () => ({
  mutationFn: (name?: string) => stableApi.createJoinToken(name)
})
