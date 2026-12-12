import type { QueryClient } from '@tanstack/vue-query'
import { useQuery } from '@tanstack/vue-query'
import { computed, effectScope, reactive, shallowRef } from 'vue'
import { planSessionsQuery } from './conversations'

// Reins' data for the whole app, as Factory's shell is for Factory: one
// observer of the conversations for the life of the app, so the rail's count
// stays current on every module's pages and events, not navigation, refresh it.
function createReinsShell(client: QueryClient) {
  return { sessions: useQuery(planSessionsQuery(), client) }
}

const current = shallowRef<ReturnType<typeof createReinsShell> | null>(null)

const reinsShellView = effectScope(true).run(() => reactive({
  sessions: computed(() => current.value?.sessions.data.value ?? [])
}))!

// Read-only and empty until it starts. Change this data with a mutation.
export function useReinsShell() {
  return reinsShellView
}

// Returns a stop
export function startReinsShell(client: QueryClient): () => void {
  const scope = effectScope(true)
  current.value = scope.run(() => createReinsShell(client))!
  return () => {
    scope.stop()
    current.value = null
  }
}
