import { fileURLToPath } from 'node:url'
import { DEFAULT_SERVER_URL } from '@corral/contracts/client'
import { darkNeutralInit } from '../../packages/frontend/ui/app/utils/dark-neutral'

// https://nuxt.com/docs/api/configuration/nuxt-config

// The shell (Library: frontend): one app made of module
// layers. It owns app.vue, the module rail, the installable app's head and
// the proxy; each module brings its own pages, queries and sidebar.

// `pnpm prototype` (D20): the same app on fixture data, generated as static
// files with relative paths and hash routes, so it runs from any sub-path in
// a sandboxed iframe with no server. Off for dev and production builds.
const prototype = process.env.CORRAL_PROTOTYPE === '1'
// `pnpm catalog` (D41): the prototype build with the catalog viewer as its
// root component in place of the shell, and no pages. scripts/catalog.ts
// sets both and adds a page per story and catalog.json.
const catalog = prototype && process.env.CORRAL_CATALOG === '1'
const viewport = { name: 'viewport', content: 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover' }
const serverUrl = process.env.CORRAL_SERVER_URL || DEFAULT_SERVER_URL
// Frames show only Corral's own pages (evidence, design previews). An agent's
// ```html block is a sandboxed srcdoc frame (D39) whose own policy stops it
// loading anything, but a frame may still navigate itself; this stops that
// leaving the origin, so a block can't open or ping an outside page.
const frameSources = { 'http-equiv': 'Content-Security-Policy', 'content': 'frame-src \'self\' blob:' }

export default defineNuxtConfig({
  // Earlier layers win where they overlap. Adding a module is adding its layer here.
  extends: ['../design-ui', '../library-ui', '../reins-ui', '../factory-ui', '../stable-ui', '../../packages/frontend/ui'],

  ...(catalog && {
    pages: false,
    hooks: {
      'app:resolve': (app) => {
        app.mainComponent = fileURLToPath(new URL('./app/catalog/CatalogApp.vue', import.meta.url))
      }
    }
  }),

  // UI only; all data is live from the servers (docs/architecture.md)
  ssr: false,

  devtools: {
    enabled: true
  },

  // The installable app (D17, design/mobile.md). In the static shell, not
  // useHead, so browsers find the manifest and iOS reads its tags before any
  // script runs. Paths are relative to the origin: Corral runs behind
  // whatever hostname the tunnel gives it (D12).
  app: {
    ...(prototype && { cdnURL: './' }),
    head: prototype
      ? { script: [{ innerHTML: darkNeutralInit }], meta: [viewport] }
      : {
          script: [{ innerHTML: darkNeutralInit }],
          meta: [
            viewport,
            frameSources,
            { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' },
            { name: 'theme-color', content: '#0f172b', media: '(prefers-color-scheme: dark)' },
            { name: 'mobile-web-app-capable', content: 'yes' },
            { name: 'apple-mobile-web-app-capable', content: 'yes' },
            { name: 'apple-mobile-web-app-title', content: 'Corral' },
            { name: 'apple-mobile-web-app-status-bar-style', content: 'default' }
          ],
          link: [
            { rel: 'manifest', href: '/manifest.webmanifest' },
            { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }
          ]
        }
  },

  // A sub-path inside a sandbox can't use history routes or a server
  router: {
    options: { hashMode: prototype }
  },

  // Stable, Reins and Library are services of their own. Until each is deployed apart,
  // the Factory server answers its API too, so each falls back to the same
  // URL. The more specific rule wins wherever both match.
  routeRules: prototype
    ? {}
    : {
        '/api/stable/**': { proxy: `${process.env.CORRAL_STABLE_URL || serverUrl}/api/stable/**` },
        '/api/reins/**': { proxy: `${process.env.CORRAL_REINS_URL || serverUrl}/api/reins/**` },
        '/api/library/**': { proxy: `${process.env.CORRAL_LIBRARY_URL || serverUrl}/api/library/**` },
        '/api/design/**': { proxy: `${process.env.CORRAL_DESIGN_URL || serverUrl}/api/design/**` },
        '/api/**': { proxy: `${serverUrl}/api/**` }
      },

  // Set by scripts/dev.ts so several checkouts can run at once
  devServer: {
    port: Number(process.env.CORRAL_WEB_PORT) || 3000
  },

  compatibilityDate: '2026-06-30',

  // Hashed assets are served precompressed when the client accepts it, so
  // direct access to the home server gets them small too (D12)
  nitro: prototype
    ? { output: { publicDir: catalog ? 'catalog-dist' : 'prototype-dist' } }
    : { compressPublicAssets: { gzip: true, brotli: true } }
})
