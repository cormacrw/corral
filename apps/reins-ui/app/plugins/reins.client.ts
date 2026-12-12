import { useQuery } from '@tanstack/vue-query'
import { addInboxSource } from '#layers/factory/app/queries/inbox'
import { provideInboxThreads } from '#layers/factory/app/features/inbox/composables/useInboxThreads'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { planSessionsQuery, reinsInboxSource } from '#layers/reins/app/queries/conversations'
import { connectReins } from '#layers/reins/app/queries/events'
import { connectReinsStream } from '#layers/reins/app/queries/stream'
import { startReinsShell, useReinsShell } from '#layers/reins/app/queries/shell'
import { usePlanThreadDelete } from '#layers/reins/app/features/plan/composables/usePlanThreadDelete'
import { usePlanThreads } from '#layers/reins/app/features/plan/composables/usePlanThreads'
import { planAttention } from '#layers/reins/app/features/plan/utils/plan-attention'
import InboxPlanThread from '#layers/reins/app/features/attention/components/InboxPlanThread.vue'
import InboxMobilePlanThread from '#layers/reins/app/features/attention/components/InboxMobilePlanThread.vue'

// Reins in the app, whichever module is on screen. Its conversations' events
// still arrive on Factory's stream (queries/events.ts). It plugs its waiting
// conversations into Factory's Inbox: the items through the Inbox's query,
// the panes and the delete through the Inbox's registry, so Factory never
// imports Reins. And it keeps its count on the rail.
export default defineNuxtPlugin({
  name: 'reins',
  dependsOn: ['query', 'factory-live'],
  setup(nuxtApp) {
    const client = nuxtApp.$queryClient
    connectReins(client)
    connectReinsStream(client)
    addInboxSource(reinsInboxSource)
    provideInboxThreads({
      pane: InboxPlanThread,
      mobilePane: InboxMobilePlanThread,
      useDelete: () => usePlanThreadDelete(),
      useGoneLink: (id) => {
        const sessions = useQuery(computed(() => ({ ...planSessionsQuery(), enabled: id() !== null })))
        return computed(() => {
          const sessionId = id()
          return sessionId && sessions.data.value?.some(s => s.id === sessionId) ? { to: planThreadPath(sessionId), label: 'Open in Chat' } : null
        })
      }
    })
    nuxtApp.hooks.hookOnce('app:created', () => {
      startReinsShell(client)
    })
    // The open conversations waiting on you
    const badges = useModuleBadges()
    const shell = useReinsShell()
    const { threads } = usePlanThreads()
    watch(() => {
      const open = new Set(threads.value)
      let count = 0
      for (const s of shell.sessions) if (open.has(s.id) && planAttention(s)) count++
      return count
    }, (count) => {
      badges.value = { ...badges.value, reins: count }
    }, { immediate: true })
  }
})
