import { queryOptions } from '@tanstack/vue-query'
import type { Delivery, DeliveryReviewActionInput, PatchDeliveryInput } from '@corral/contracts'
import { api } from '#layers/factory/app/queries/api'
import { defineMutation } from './dependencies'
import { keys } from './keys'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'

export const deliveriesQuery = (slug: string) => queryOptions({ queryKey: keys.deliveries.list(slug), queryFn: () => api.deliveries.list(slug) })
export const deliveryQuery = (id: string) => queryOptions({ queryKey: keys.deliveries.detail(id), queryFn: () => api.deliveries.get(id) })
export const deliveryHistoryQuery = (id: string) => queryOptions({ queryKey: keys.deliveries.history(id), queryFn: () => api.deliveries.history(id) })

export const patchDelivery = defineMutation<Delivery, { id: string, input: PatchDeliveryInput }>({
  mutationFn: ({ id, input }) => api.deliveries.patch(id, input),
  invalidates: (_, { id }) => [keys.deliveries.lists(), keys.deliveries.detail(id)]
})

export const setDeliveryDependencies = defineMutation<Delivery, { id: string, dependsOn: string[] }>({
  mutationFn: ({ id, dependsOn }) => api.deliveries.setDependencies(id, dependsOn),
  invalidates: (_, { id }) => [keys.deliveries.lists(), keys.deliveries.detail(id), keys.tasks.lists()]
})

export const reviewDelivery = defineMutation<{ ok: boolean }, { id: string, input: DeliveryReviewActionInput }>({
  mutationFn: ({ id, input }) => api.deliveries.review(id, input),
  invalidates: (_, { id }) => [keys.inbox(), keys.deliveries.lists(), keys.deliveries.detail(id)],
  onConflict: ({ id }) => [keys.inbox(), keys.deliveries.detail(id)]
})

export const retryDeliverySync = defineMutation<{ ok: boolean }, { id: string }>({
  mutationFn: ({ id }) => api.deliveries.retrySync(id),
  invalidates: (_, { id }) => [keys.inbox(), keys.deliveries.lists(), keys.deliveries.detail(id)]
})

export const deliveryReviewQuery = (id: string) => queryOptions({ queryKey: keys.deliveries.review(id), queryFn: () => api.deliveries.getReview(id), staleTime: POLL_STALE_MS })
export const deliveryActivityQuery = (id: string) => queryOptions({ queryKey: keys.deliveries.activity(id), queryFn: () => api.deliveries.activity(id) })
