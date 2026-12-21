import { queryOptions } from '@tanstack/vue-query'
import type { RunnerStatus } from '@corral/contracts'
import { defineMutation } from '#layers/ui/app/lib/query'
import { stableApi } from './api'

// Stable's data, under its own key so it never meets Factory's. Stable has no
// event stream yet, so the status polls; TanStack skips the tick while the
// tab is hidden. Adding a machine polls faster until it shows up.
export const stableKeys = {
  all: ['stable'] as const,
  status: () => ['stable', 'status'] as const
}

const POLL_MS = 5_000
export const JOINING_POLL_MS = 2_000

export const stableStatusQuery = (refetchInterval = POLL_MS) => queryOptions({
  queryKey: stableKeys.status(),
  queryFn: () => stableApi.status(),
  refetchInterval,
  staleTime: 0
})

export const setMachinePaused = defineMutation<unknown, { id: string, paused: boolean }>({
  mutationFn: ({ id, paused }) => stableApi.setPaused(id, paused),
  invalidates: [stableKeys.status()]
})

// Asks the machine to update once its runs drain (D25)
export const updateMachine = defineMutation<unknown, string>({
  mutationFn: runnerId => stableApi.updateRunner(runnerId),
  invalidates: [stableKeys.status()]
})

// Forgets an offline machine. It drops out of the list at once; a refusal
// (it came back online meanwhile) refetches, so the list shows why.
export const forgetMachine = defineMutation<unknown, string>({
  mutationFn: runnerId => stableApi.forgetRunner(runnerId),
  write: (client, _, runnerId) => {
    client.setQueryData<RunnerStatus>(stableKeys.status(), status => status && { ...status, runners: status.runners.filter(r => r.id !== runnerId) })
  },
  invalidates: [stableKeys.status()],
  onErrorInvalidates: () => [stableKeys.status()]
})

// A one-time token for a new machine, with the commands that use it
export const createJoinToken = {
  mutationFn: (name?: string) => stableApi.createJoinToken(name)
}
