import { VueQueryPlugin } from '@tanstack/vue-query'
import { createQueryClient } from '#layers/ui/app/lib/query-client'

// The app is client-only (ssr: false), so there is no state to dehydrate.
// Named, so a module's plugin can wait for it with `dependsOn: ['query']`.
export default defineNuxtPlugin({
  name: 'query',
  setup(nuxtApp) {
    const queryClient = createQueryClient()
    nuxtApp.vueApp.use(VueQueryPlugin, { queryClient })
    return { provide: { queryClient } }
  }
})
