import { queryOptions } from '@tanstack/vue-query'
import type { PerfWindow } from '@corral/contracts'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'
import { api } from '#layers/factory/app/queries/api'
import { keys } from './keys'

export const performanceQuery = (window: PerfWindow) => queryOptions({
  queryKey: keys.performance(window),
  queryFn: () => api.perfSummary(window),
  staleTime: POLL_STALE_MS
})
