import { fileURLToPath } from 'node:url'

// Library (D38): the living documentation the librarian keeps. Its pages live
// under /library and talk only to /api/library, through its own client. It
// sits above Factory to render pages with Factory's Markdown, which links
// task refs; Factory never imports Library.
const app = (path: string) => fileURLToPath(new URL(`./app/${path}`, import.meta.url))

export default defineNuxtConfig({
  extends: ['../factory-ui'],
  $meta: { name: 'library' },

  components: [
    { path: app('features'), pattern: '*/components/**/*.{vue,ts}', ignore: ['**/*.test.ts'], pathPrefix: false }
  ],
  imports: { dirs: [app('features/*/composables')] },

  compatibilityDate: '2026-06-30'
})
