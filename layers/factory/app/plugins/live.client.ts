import { connectQueries } from '#layers/factory/app/queries/live'
import { startShell, useShell } from '#layers/factory/app/queries/shell'
import { useLive } from '#layers/factory/app/queries/stream'
import { usePlanThreads } from '#layers/factory/app/features/plan/composables/usePlanThreads'
import { planAttention } from '#layers/factory/app/features/plan/utils/plan-attention'

// Factory's live data, for the whole app whichever module is on screen, so
// coming back to Factory shows current data at once. Events reach the query
// cache (.corral/wiki/query-layer.md); the shell's long-lived observers start
// once the first navigation is through, because the setup middleware has its
// own cold-start request that mustn't wait out their retries. One live
// connection (design/app-shell.md), opened once the app has mounted.
export default defineNuxtPlugin({
  name: 'factory-live',
  dependsOn: ['query'],
  setup(nuxtApp) {
    const client = nuxtApp.$queryClient
    connectQueries(client)
    const live = useLive()
    nuxtApp.hooks.hookOnce('app:created', () => {
      startShell(client)
    })
    nuxtApp.hooks.hookOnce('app:mounted', () => live.connect())
    // The Inbox's rail button shows what needs you, on every module's pages
    const badges = useModuleBadges()
    const shell = useShell()
    watch(() => shell.inboxCount, (count) => {
      badges.value = { ...badges.value, inbox: count }
    }, { immediate: true })
    // Reins': open conversations waiting on you
    const { threads } = usePlanThreads()
    watch(() => shell.planSessions.filter(s => threads.value.includes(s.id) && planAttention(s)).length, (count) => {
      badges.value = { ...badges.value, reins: count }
    }, { immediate: true })
  }
})
