// Works out which packages' tests a CI run needs, from what the branch changed
// since it left main. ci.yml's `affected` job runs it before anything is
// installed, so it imports only Node (Library: development/checks-and-ci).
//
//   node scripts/ci-affected.ts
//
// It selects, never caches: a package's tests either run fresh or aren't
// picked. Anything it can't place runs every package, and a failure here fails
// the `ci` check.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join, matchesGlob, resolve } from 'node:path'

export interface WorkspacePackage {
  name: string
  // Relative to the repository root
  dir: string
  // Workspace packages it depends on, by name
  deps: string[]
  // Whether it has a test script
  test: boolean
}

export interface TurboConfig {
  globalDependencies?: string[]
  tasks?: Record<string, { cache?: boolean, inputs?: string[] }>
}

export interface Selection {
  // Every package's tests run, whatever changed
  all: boolean
  reason: string
  // Names of the packages whose tests run, sorted
  packages: string[]
}

// A change to any of these runs every package's tests, with Turbo's
// globalDependencies: they decide what is installed, how tests run or what
// this script selects.
export const RUN_EVERYTHING = [
  'pnpm-lock.yaml',
  'package.json',
  'pnpm-workspace.yaml',
  'turbo.json',
  '.github/**',
  'patches/**',
  'scripts/ci-affected.ts'
]

// Files outside every package that no test reads. Any other file outside a
// package runs everything, so a new root file is safe until it is listed here.
export const NO_TESTS = ['docs/**', '.corral/**', '*.md']

// The packages ci.yml gives their own job. The rest share `test-rest`.
const FACTORY = '@corral/factory-svc'
const DB = '@corral/db'

const ROOT_INPUT = '$TURBO_ROOT$/'

const matchesAny = (file: string, globs: readonly string[]) => globs.some(glob => matchesGlob(file, glob))

// What a package's tests read outside the package, as turbo.json declares it:
// the `$TURBO_ROOT$/` inputs of its `<package>#test` task.
function declaredInputs(turbo: TurboConfig) {
  const inputs = new Map<string, string[]>()
  for (const [task, config] of Object.entries(turbo.tasks ?? {})) {
    if (!task.endsWith('#test')) continue
    const globs = (config.inputs ?? []).filter(input => input.startsWith(ROOT_INPUT)).map(input => input.slice(ROOT_INPUT.length))
    if (globs.length) inputs.set(task.slice(0, -'#test'.length), globs)
  }
  return inputs
}

// `changed` is every path the branch changed since it left main, or null when
// that can't be known.
export function selectTests(changed: string[] | null, packages: WorkspacePackage[], turbo: TurboConfig, unknown = 'no base to compare with'): Selection {
  const tested = packages.filter(pkg => pkg.test).map(pkg => pkg.name).sort()
  const everything = (reason: string): Selection => ({ all: true, reason, packages: tested })
  if (!changed) return everything(unknown)

  const inputs = declaredInputs(turbo)
  for (const name of inputs.keys()) {
    if (!packages.some(pkg => pkg.name === name)) throw new Error(`turbo.json declares test inputs for ${name}, which is not a workspace package`)
  }
  const global = [...RUN_EVERYTHING, ...(turbo.globalDependencies ?? [])]
  // Longest folder first, so a package inside another's folder owns its files
  const byDepth = [...packages].sort((a, b) => b.dir.length - a.dir.length)

  const touched = new Set<string>()
  for (const file of changed) {
    if (matchesAny(file, global)) return everything(`${file} changed`)
    const owner = byDepth.find(pkg => file.startsWith(`${pkg.dir}/`))
    const readers = [...inputs].filter(([, globs]) => matchesAny(file, globs)).map(([name]) => name)
    if (owner) touched.add(owner.name)
    for (const name of readers) touched.add(name)
    if (!owner && !readers.length && !matchesAny(file, NO_TESTS)) return everything(`${file} changed, which is outside every package`)
  }

  // A package whose tests read a folder of another package depends on it too,
  // so what that package depends on reaches the tests that read it
  const reads = new Map([...inputs].map(([name, globs]) => [name, globs.flatMap((glob) => {
    const folder = glob.split(/[*?[{]/)[0]!
    const read = byDepth.find(pkg => folder.startsWith(`${pkg.dir}/`))
    return read && read.name !== name ? [read.name] : []
  })]))
  const dependsOn = (pkg: WorkspacePackage) => [...pkg.deps, ...(reads.get(pkg.name) ?? [])]

  // Everything that depends on a touched package, however far up
  const affected = new Set(touched)
  for (let grew = true; grew;) {
    grew = false
    for (const pkg of packages) {
      if (!affected.has(pkg.name) && dependsOn(pkg).some(dep => affected.has(dep))) {
        affected.add(pkg.name)
        grew = true
      }
    }
  }
  const selected = tested.filter(name => affected.has(name))
  return {
    all: false,
    reason: touched.size ? `changed: ${[...touched].sort().join(', ')}` : 'no package changed',
    packages: selected
  }
}

// What ci.yml's jobs read. `rest` is the Turbo filter for the `test-rest` job.
export function jobOutputs(selection: Selection) {
  const rest = selection.packages.filter(name => name !== FACTORY && name !== DB)
  return {
    all: String(selection.all),
    any: String(selection.packages.length > 0),
    factory: String(selection.packages.includes(FACTORY)),
    db: String(selection.packages.includes(DB)),
    // Excluding the two beats naming the rest when everything runs: nothing can be left out
    rest: selection.all ? `--filter=!${FACTORY} --filter=!${DB}` : rest.map(name => `--filter=${name}`).join(' '),
    packages: selection.packages.join(' ')
  }
}

// The `packages:` globs of pnpm-workspace.yaml. Read by hand, because nothing
// is installed when this runs.
export function workspaceGlobs(yaml: string) {
  const globs: string[] = []
  let inside = false
  for (const line of yaml.split('\n')) {
    if (/^packages:\s*$/.test(line)) inside = true
    else if (inside && /^\s+-\s+/.test(line)) globs.push(line.replace(/^\s+-\s+/, '').trim().replace(/^['"]|['"]$/g, ''))
    else if (inside && line.trim() && !line.trim().startsWith('#')) inside = false
  }
  return globs
}

export function readWorkspace(root: string): WorkspacePackage[] {
  const globs = workspaceGlobs(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))
  const manifests = execFileSync('git', ['ls-files', '-z', '--', '*package.json'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(file => file.endsWith('/package.json') && matchesAny(dirname(file), globs))
  const read = manifests.map((file) => {
    const manifest = JSON.parse(readFileSync(join(root, file), 'utf8')) as { name: string, scripts?: Record<string, string> } & Record<string, unknown>
    return { dir: dirname(file), manifest }
  })
  if (!read.length) throw new Error('No workspace packages found from pnpm-workspace.yaml')
  const names = new Set(read.map(({ manifest }) => manifest.name))
  return read.map(({ dir, manifest }) => ({
    name: manifest.name,
    dir,
    deps: ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(field => Object.keys((manifest[field] ?? {}) as Record<string, string>))
      .filter(dep => names.has(dep)),
    test: Boolean(manifest.scripts?.test)
  }))
}

// Every path the branch changed since it left main. Null when there is nothing
// to compare with: main is unknown, or the branch has no commit beyond it.
function changedSinceMain(root: string): string[] | null {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  let base: string
  try {
    base = git('merge-base', 'origin/main', 'HEAD').trim()
    if (!base || base === git('rev-parse', 'HEAD').trim()) return null
  } catch {
    return null
  }
  // --no-renames: a moved file counts in the package it left and the one it joined
  return git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD').split('\0').filter(Boolean)
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..')
  const packages = readWorkspace(root)
  const turbo = JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8')) as TurboConfig
  // Only a push compares with main. The nightly run and a run started by hand run everything.
  const event = process.env.GITHUB_EVENT_NAME ?? 'push'
  const selection = event === 'push'
    ? selectTests(changedSinceMain(root), packages, turbo)
    : selectTests(null, packages, turbo, `started by ${event}`)
  const outputs = jobOutputs(selection)

  const skipped = packages.filter(pkg => pkg.test && !selection.packages.includes(pkg.name)).map(pkg => pkg.name).sort()
  const summary = [
    selection.all ? `Every package's tests run: ${selection.reason}.` : `Tests run for the packages this branch affects (${selection.reason}).`,
    `Selected (${selection.packages.length}): ${selection.packages.join(', ') || 'none'}`,
    `Not selected (${skipped.length}): ${skipped.join(', ') || 'none'}`
  ].join('\n')
  console.log(summary)
  for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(''))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.replaceAll('\n', '\n\n')}\n`)
}
