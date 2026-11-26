import { fileURLToPath } from 'node:url'

// Stable: the machines that run agents, and the network they join. Its pages
// live under /stable and talk only to /api/stable, through its own client.
const app = (path: string) => fileURLToPath(new URL(`./app/${path}`, import.meta.url))

export default defineNuxtConfig({
  extends: ['../../packages/frontend/ui'],
  $meta: { name: 'stable' },

  components: [
    { path: app('features'), pattern: '*/components/**/*.{vue,ts}', ignore: ['**/*.test.ts'], pathPrefix: false }
  ],
  imports: { dirs: [app('features/*/composables')] },

  compatibilityDate: '2026-06-30'
})
