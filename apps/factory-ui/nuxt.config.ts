import { fileURLToPath } from 'node:url'

// Factory (D7): the agent factory, Corral as it was before the platform split.
// It's the default module, so its pages keep the root URLs (/, /projects/…,
// /inbox, /plan, /settings/…). It uses Stable for machine helpers and the ui
// layer for everything visual.
const app = (path: string) => fileURLToPath(new URL(`./app/${path}`, import.meta.url))

export default defineNuxtConfig({
  extends: ['../stable-ui', '../../packages/frontend/ui'],
  $meta: { name: 'factory' },

  // Feature folders own their components and composables; names stay global
  // and unique, so a feature can be reorganised without touching its callers
  components: [
    { path: app('components/shared'), pathPrefix: false },
    { path: app('features'), pattern: '*/components/**/*.{vue,ts}', ignore: ['**/*.test.ts'], pathPrefix: false }
  ],
  imports: { dirs: [app('features/*/composables')], presets: [{ from: app('queries/shell'), imports: ['useShell'] }] },

  compatibilityDate: '2026-06-30'
})
