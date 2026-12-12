import { queryOptions } from '@tanstack/vue-query'
import type { Epic, EpicReviewActionInput, PatchEpicInput } from '@corral/contracts'
import { api } from '#layers/factory/app/queries/api'
import { defineMutation } from './dependencies'
import { keys } from './keys'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'

export const epicsQuery = (slug: string) => queryOptions({ queryKey: keys.epics.list(slug), queryFn: () => api.epics.list(slug) })
export const epicQuery = (id: string) => queryOptions({ queryKey: keys.epics.detail(id), queryFn: () => api.epics.get(id) })
export const epicHistoryQuery = (id: string) => queryOptions({ queryKey: keys.epics.history(id), queryFn: () => api.epics.history(id) })

export const patchEpic = defineMutation<Epic, { id: string, input: PatchEpicInput }>({
  mutationFn: ({ id, input }) => api.epics.patch(id, input),
  invalidates: (_, { id }) => [keys.epics.lists(), keys.epics.detail(id)]
})

export const setEpicDependencies = defineMutation<Epic, { id: string, dependsOn: string[] }>({
  mutationFn: ({ id, dependsOn }) => api.epics.setDependencies(id, dependsOn),
  invalidates: (_, { id }) => [keys.epics.lists(), keys.epics.detail(id), keys.tasks.lists()]
})

export const reviewEpic = defineMutation<{ ok: boolean }, { id: string, input: EpicReviewActionInput }>({
  mutationFn: ({ id, input }) => api.epics.review(id, input),
  invalidates: (_, { id }) => [keys.inbox(), keys.epics.lists(), keys.epics.detail(id)],
  onConflict: ({ id }) => [keys.inbox(), keys.epics.detail(id)]
})

export const retryEpicSync = defineMutation<{ ok: boolean }, { id: string }>({
  mutationFn: ({ id }) => api.epics.retrySync(id),
  invalidates: (_, { id }) => [keys.inbox(), keys.epics.lists(), keys.epics.detail(id)]
})

export const epicReviewQuery = (id: string) => queryOptions({ queryKey: keys.epics.review(id), queryFn: () => api.epics.getReview(id), staleTime: POLL_STALE_MS })
export const epicActivityQuery = (id: string) => queryOptions({ queryKey: keys.epics.activity(id), queryFn: () => api.epics.activity(id) })
