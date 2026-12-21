import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'

// The shared base every module builds on (D32): stock shadcn-vue, the App*
// composites, the theme, fonts, icons, colour mode and the query client.
// Paths are absolute because `~` and `@` in a layer's config mean the app
// that extends it, not this folder.
const app = (path?: string) => fileURLToPath(new URL(path ? `./app/${path}` : './app', import.meta.url))
const prototype = process.env.CORRAL_PROTOTYPE === '1'

export default defineNuxtConfig({
  modules: [
    '@nuxt/eslint',
    '@nuxt/icon',
    '@nuxtjs/color-mode',
    'shadcn-nuxt'
  ],
  $meta: { name: 'ui' },

  components: [
    { path: app('components/app'), pathPrefix: false },
    { path: app('components/shared'), pathPrefix: false }
  ],

  css: [app('assets/css/main.css'), createRequire(import.meta.url).resolve('vue-sonner/style.css')],

  colorMode: { classSuffix: '' },

  // Stock shadcn-vue imports its siblings through `@/components/ui`, so `@`
  // is this layer's app folder everywhere. `~` stays the extending app's.
  alias: { '@': app() },

  // Story files (D41) sit beside their components and aren't components
  ignore: ['**/*.stories.ts'],

  // Swaps each module's API for fixtures (app/prototype in each layer); a
  // constant, so dev and production builds drop the fixtures entirely
  vite: {
    plugins: [tailwindcss()],
    define: { 'import.meta.prototype': JSON.stringify(prototype) }
  },

  // No icon server and no network, in every build: bundle each icon the code
  // names. The scan runs in every layer's folder, so a layer's icons are found
  // wherever it lives. A name built at runtime would not be found, so write
  // names out in full. Its CSS goes in Tailwind's base layer, so `size-*` and
  // other utilities win.
  icon: { provider: 'none', cssLayer: 'base', clientBundle: { scan: { globInclude: ['app/**/*.{vue,ts}'] }, sizeLimitKb: 0 } },

  ...(prototype && { plugins: [app('prototype/storage.client.ts')] }),

  compatibilityDate: '2026-06-30',

  // A misspelled or unregistered component fails typecheck instead of
  // rendering as an empty unknown element
  typescript: {
    tsConfig: { vueCompilerOptions: { checkUnknownComponents: true } }
  },

  eslint: {
    config: {
      stylistic: {
        commaDangle: 'never',
        braceStyle: '1tbs'
      }
    }
  },

  // Stock shadcn-vue primitives, auto-imported as <UiButton> and so on
  shadcn: { prefix: 'Ui', componentDir: app('components/ui') }
})
