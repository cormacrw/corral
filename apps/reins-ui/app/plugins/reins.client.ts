import { connectReins } from '#layers/reins/app/queries/events'
import { connectReinsStream } from '#layers/reins/app/queries/stream'
import { startReinsShell, useReinsShell } from '#layers/reins/app/queries/shell'
import { waitingThreads } from '#layers/reins/app/features/plan/utils/plan-attention'

export default defineNuxtPlugin({
  name: 'reins',
  dependsOn: ['query', 'factory-live'],
  setup(nuxtApp) {
    const client = nuxtApp.$queryClient
    connectReins(client)
    connectReinsStream(client)
    nuxtApp.hooks.hookOnce('app:created', () => {
      startReinsShell(client)
    })
    const badges = useModuleBadges()
    const shell = useReinsShell()
    watch(() => waitingThreads(shell.sessions).length, (count) => {
      badges.value = { ...badges.value, reins: count }
    }, { immediate: true })
  }
})
