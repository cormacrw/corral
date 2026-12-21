import { fileURLToPath } from 'node:url'

// Design (D41): each project's component catalog and the live sessions with a
// designer. Its pages live under /design and talk only to /api/design, through
// its own client. It sits above Reins, whose conversation components a
// session reuses; neither Reins nor Factory imports Design.
const app = (path: string) => fileURLToPath(new URL(`./app/${path}`, import.meta.url))

export default defineNuxtConfig({
  extends: ['../reins-ui'],
  $meta: { name: 'design' },

  components: [
    { path: app('features'), pattern: '*/components/**/*.{vue,ts}', ignore: ['**/*.test.ts'], pathPrefix: false }
  ],
  imports: { dirs: [app('features/*/composables')] },

  compatibilityDate: '2026-06-30'
})
