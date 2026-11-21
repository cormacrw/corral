import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PAGE_PATTERNS } from '@corral/contracts/client'
import { expect, it } from 'vitest'

// The perf plugin records a page only under a known pattern. A page is each
// route's last match: a file whose folder holds child pages wraps them instead.
// Every module layer's pages count: the shell routes to all of them.
it('names every page the app routes to', () => {
  const layers = fileURLToPath(new URL('../../..', import.meta.url))
  const roots = readdirSync(layers).map(layer => join(layers, layer, 'app', 'pages')).filter(root => existsSync(root))
  const files = roots.flatMap(root => (readdirSync(root, { recursive: true }) as string[]).filter(file => file.endsWith('.vue')).map(file => file.replaceAll('\\', '/').slice(0, -'.vue'.length)))
  const pages = files.filter(file => !files.some(other => other.startsWith(`${file}/`)))
  const patterns = pages.map(file => `/${file}`.replace(/\/index$/, '') || '/')
  expect([...PAGE_PATTERNS].sort()).toEqual([...new Set(patterns)].sort())
})
