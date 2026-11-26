import { fileURLToPath } from 'node:url'

// Reins (D36): talking to Juno, the agent for all of Corral. Its pages live
// under /reins and talk only to /api/reins, through its own client. It sits
// above Factory: a conversation shows Factory's tasks, plans and flyouts, so
// Reins uses Factory and Factory never imports Reins. Where Factory shows
// Reins' conversations (the Inbox), Reins plugs them in (plugins/reins.client.ts).
const app = (path: string) => fileURLToPath(new URL(`./app/${path}`, import.meta.url))

export default defineNuxtConfig({
  extends: ['../factory-ui'],
  $meta: { name: 'reins' },

  components: [
    { path: app('features'), pattern: '*/components/**/*.{vue,ts}', ignore: ['**/*.test.ts'], pathPrefix: false }
  ],
  imports: { dirs: [app('features/*/composables')] },

  compatibilityDate: '2026-06-30'
})
