import { waitingThreads } from '#layers/reins/app/features/plan/utils/plan-attention'
import { useQuery } from '@tanstack/vue-query'
import { planSessionsQuery, usePlanStarts } from '#layers/reins/app/queries/conversations'
import type { Ref } from 'vue'
import type { PlanSession } from '@corral/contracts'

// The Plan sessions open as threads (design/plan.md), in their order. Kept in
// localStorage and shared by both Plan pages, so it lives in a detached
// scope rather than whichever page asked first.
let open: Ref<string[]> | null = null

export function usePlanThreads() {
  open ??= effectScope(true).run(() => useLocalStorage<string[]>('corral.plan.tabs', []))!
  const threads = open

  function add(id: string): void {
    if (!threads.value.includes(id)) threads.value = [...threads.value, id]
  }
  function remove(id: string): void {
    threads.value = threads.value.filter(x => x !== id)
  }
  function prune(existing: string[]): void {
    const keep = new Set(existing)
    if (threads.value.some(id => !keep.has(id))) threads.value = threads.value.filter(id => keep.has(id))
  }

  return { threads, add, remove, prune }
}

// The open sessions in the side nav and mobile switcher.
// Status comes from the sessions query, which plan.session events keep
// current. Call it from a component: it tracks the current session as a thread.
export function useOpenPlanSessions() {
  const query = useQuery(planSessionsQuery())
  const planSessions = computed(() => query.data.value ?? [])
  const pending = usePlanStarts()
  const route = useRoute()
  const { threads, add, remove, prune } = usePlanThreads()

  // A start may still be in flight. Once listed, the server's session
  // takes precedence over the start retained in the cache.
  const byId = computed(() => {
    const all = new Map(planSessions.value.map(s => [s.id, s]))
    for (const { session } of Object.values(pending.entries.value)) {
      if (!all.has(session.id)) all.set(session.id, session)
    }
    return all
  })
  const active = computed(() => typeof route.params.sessionId === 'string' ? route.params.sessionId : null)
  // A link can display a closed conversation without persisting it as an
  // open tab. Wait for the list on reload before deciding whether to add it.
  watch(() => active.value && byId.value.get(active.value)?.closed === false ? active.value : null, (id) => {
    if (id) add(id)
  }, { immediate: true, flush: 'sync' })
  watch(() => query.isSuccess.value, (loaded) => {
    if (loaded) prune([...byId.value.values()].filter(s => !s.closed).map(s => s.id))
  }, { immediate: true })

  const sessions = computed(() => {
    const tabs = threads.value.map(id => byId.value.get(id)).filter((s): s is PlanSession => s !== undefined)
    const openIds = new Set(threads.value)
    return [...tabs, ...waitingThreads(planSessions.value).filter(s => !openIds.has(s.id))]
  })

  // Remove live closures even when the conversation isn't on screen.
  watch(planSessions, (next, previous) => {
    const wasOpen = new Set(previous.filter(s => !s.closed).map(s => s.id))
    for (const session of next) {
      if (session.closed && wasOpen.has(session.id)) remove(session.id)
    }
  }, { flush: 'sync' })

  return { active, sessions, remove }
}
