// Fails on an import across the workspace's boundaries. Runs with the scripts
// package's lint, so `pnpm run check` catches a new one.
//
//   node scripts/check-boundaries.ts
//
// Every workspace package is one of three kinds, by where it lives:
//
// - shared:   packages/shared/*, safe in the browser and in Node
// - frontend: packages/frontend/* and the apps/*-ui (the web shell and its layers)
// - backend:  packages/backend/*, the apps/*-svc and apps/runner
//
// Shared code imports only shared code. Frontend and backend import their own
// kind and shared, never each other. One backend app never imports another:
// services talk through the links in @corral/contracts/app-links, and only
// apps/demo-svc puts several in one process. Tests are the exception: a
// service's tests may wire the real services it talks to.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, normalize, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

type Kind = 'shared' | 'frontend' | 'backend'

interface Workspace {
  dir: string
  name: string
  kind: Kind
  // An app: one of apps/*, which nothing but tests and the demo imports
  app: boolean
}

const ALLOWED: Record<Kind, readonly Kind[]> = {
  shared: ['shared'],
  frontend: ['frontend', 'shared'],
  backend: ['backend', 'shared']
}

// Composes the services in one process (the demo)
const COMPOSITION_ROOTS = ['apps/demo-svc']

// Test files, and the test support that wires services together
const TEST_FILE = /\.test\.ts$|\.perf\.ts$|\/test-app\.ts$|-fixture\.ts$|\/testing\.ts$|\/vitest\.[a-z]+\.ts$/

function kindOf(dir: string): Kind | undefined {
  if (dir.startsWith('packages/shared/')) return 'shared'
  if (dir.startsWith('packages/frontend/') || /^apps\/[^/]+-ui$/.test(dir)) return 'frontend'
  if (dir.startsWith('packages/backend/') || /^apps\/[^/]+-svc$/.test(dir) || dir === 'apps/runner') return 'backend'
  return undefined
}

const tracked = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(file => file && !file.includes('node_modules/') && existsSync(join(root, file)))

const workspaces: Workspace[] = []
const unclassified: string[] = []
for (const file of tracked.filter(f => f.endsWith('/package.json'))) {
  const dir = dirname(file)
  const kind = kindOf(dir)
  if (!kind) {
    unclassified.push(dir)
    continue
  }
  const { name } = JSON.parse(readFileSync(join(root, file), 'utf8')) as { name: string }
  workspaces.push({ dir, name, kind, app: dir.startsWith('apps/') })
}
if (unclassified.length > 0) {
  console.error(`Workspace packages outside packages/{shared,frontend,backend}/, apps/*-ui, apps/*-svc and apps/runner:\n  ${unclassified.join('\n  ')}`)
  process.exit(1)
}

const byName = new Map(workspaces.map(w => [w.name, w]))
const owner = (file: string) => workspaces.filter(w => file.startsWith(`${w.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0]

// A layer's alias is its Nuxt name (`$meta.name`): `ui` is packages/frontend/ui,
// any other is apps/<name>-ui
function layer(name: string): Workspace | undefined {
  const dir = name === 'ui' ? 'packages/frontend/ui' : `apps/${name}-ui`
  return workspaces.find(w => w.dir === dir)
}

function target(from: string, specifier: string): Workspace | undefined {
  if (specifier.startsWith('.')) return owner(normalize(join(dirname(from), specifier)))
  if (specifier.startsWith('#layers/')) return layer(specifier.slice('#layers/'.length).split('/')[0]!)
  const name = /^@corral\/[^/]+/.exec(specifier)?.[0]
  return name ? byName.get(name) : undefined
}

const IMPORT = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|vi\.mock\(\s*['"]([^'"]+)['"]/g

const problems: string[] = []
const sources = tracked.filter(file => /\.(ts|vue|mjs)$/.test(file) && !file.includes('/migrations/'))
for (const file of sources) {
  const from = owner(file)
  if (!from) continue
  const test = TEST_FILE.test(file)
  for (const match of readFileSync(join(root, file), 'utf8').matchAll(IMPORT)) {
    const specifier = match[1] ?? match[2] ?? match[3]!
    const to = target(file, specifier)
    if (!to || to === from) continue
    if (!ALLOWED[from.kind].includes(to.kind)) {
      problems.push(`${file}: ${from.kind} code imports ${to.kind} ${to.name} (${specifier})`)
    } else if (from.kind === 'backend' && to.app && !test && !COMPOSITION_ROOTS.includes(from.dir)) {
      problems.push(`${file}: imports another app, ${to.name} (${specifier}); use a link in @corral/contracts/app-links, or compose them in apps/demo-svc`)
    }
  }
}

if (problems.length > 0) {
  console.error(`Imports across the workspace's boundaries (${problems.length}). Shared imports shared; frontend and backend import their own kind and shared; a backend app imports no other app outside tests and apps/demo-svc:\n`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`No imports across boundaries in ${sources.length} files of ${workspaces.length} packages`)
