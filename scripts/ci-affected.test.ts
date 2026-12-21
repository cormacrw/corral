import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { jobOutputs, readWorkspace, selectTests, workspaceGlobs, type TurboConfig, type WorkspacePackage } from './ci-affected.ts'

// The real workspace and turbo.json: what CI selects for this repository
const root = resolve(import.meta.dirname, '..')
const packages = readWorkspace(root)
const turbo = JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8')) as TurboConfig
const tested = packages.filter(pkg => pkg.test).map(pkg => pkg.name).sort()
const select = (...changed: string[]) => selectTests(changed, packages, turbo)

describe('the tests CI selects for this repository', () => {
  it('skips factory-svc and every backend package for a UI-only change', () => {
    const selection = select('apps/factory-ui/app/pages/index.vue')
    expect(selection.all).toBe(false)
    expect(selection.packages).toEqual(['@corral/design-ui', '@corral/factory-ui', '@corral/library-ui', '@corral/reins-ui', '@corral/web-ui'])
    expect(jobOutputs(selection)).toMatchObject({
      any: 'true',
      factory: 'false',
      db: 'false',
      rest: '--filter=@corral/design-ui --filter=@corral/factory-ui --filter=@corral/library-ui --filter=@corral/reins-ui --filter=@corral/web-ui'
    })
  })

  it('runs every package that depends on core, factory-svc among them', () => {
    const selection = select('packages/shared/core/src/index.ts')
    const dependents = (name: string): string[] => packages.filter(pkg => pkg.deps.includes(name)).flatMap(pkg => [pkg.name, ...dependents(pkg.name)])
    const expected = [...new Set(['@corral/core', ...dependents('@corral/core')])].filter(name => tested.includes(name)).sort()
    expect(selection.all).toBe(false)
    expect(selection.packages).toEqual(expected)
    expect(selection.packages).toContain('@corral/factory-svc')
    expect(selection.packages).toContain('@corral/db')
    // A package that depends on nothing core touches is left out
    expect(selection.packages).not.toContain('@corral/stable-protocol')
    expect(jobOutputs(selection)).toMatchObject({ factory: 'true', db: 'true' })
  })

  it('runs no tests for docs and .corral changes', () => {
    const selection = select('docs/decisions.md', '.corral/agents/developer.md', 'README.md')
    expect(selection).toMatchObject({ all: false, packages: [] })
    expect(jobOutputs(selection)).toMatchObject({ any: 'false', factory: 'false', db: 'false', rest: '' })
  })

  it.each([
    'pnpm-lock.yaml',
    'turbo.json',
    '.github/workflows/ci.yml',
    '.github/actions/setup/action.yml',
    'package.json',
    'pnpm-workspace.yaml',
    'patches/vitest@5.0.5.patch',
    'eslint.config.mjs',
    'scripts/check-cpus.ts',
    'scripts/ci-affected.ts'
  ])('runs every package when %s changes', (file) => {
    const selection = select('docs/decisions.md', file)
    expect(selection.all).toBe(true)
    expect(selection.packages).toEqual(tested)
    expect(jobOutputs(selection)).toMatchObject({ any: 'true', factory: 'true', db: 'true', rest: '--filter=!@corral/factory-svc --filter=!@corral/db' })
  })

  it('runs every package for a file outside every package that is not known to be unread', () => {
    expect(select('docker-compose.yml').all).toBe(true)
    expect(select('deploy/runner/docker-compose.yml').all).toBe(true)
  })

  it('runs the tests that read the deploy scripts when only those change', () => {
    const selection = select('scripts/deploy/auto-deploy.sh')
    expect(selection.all).toBe(false)
    // auto-deploy.test.ts is factory-svc's and host-updater.test.ts the runner's
    expect(selection.packages).toEqual(expect.arrayContaining(['@corral/factory-svc', '@corral/runner', '@corral/scripts']))
    expect(selection.packages).not.toContain('@corral/factory-ui')
  })

  it('runs factory-svc when the runner code its fixtures import changes', () => {
    expect(select('apps/runner/src/factory/integration.ts').packages).toContain('@corral/factory-svc')
  })

  it('runs factory-ui when another layer adds a page', () => {
    expect(select('apps/library-ui/app/pages/library/index.vue').packages).toContain('@corral/factory-ui')
  })

  it('runs everything when the changes are unknown', () => {
    expect(selectTests(null, packages, turbo)).toMatchObject({ all: true, packages: tested })
  })

  it('never caches a test task', () => {
    const tasks = Object.entries(turbo.tasks ?? {}).filter(([task]) => task === 'test' || task.endsWith('#test'))
    expect(tasks.length).toBeGreaterThan(0)
    for (const [task, config] of tasks) expect(config.cache, task).toBe(false)
  })
})

describe('selectTests', () => {
  const workspace: WorkspacePackage[] = [
    { name: 'base', dir: 'packages/base', deps: [], test: true },
    { name: 'mid', dir: 'packages/mid', deps: ['base'], test: false },
    { name: 'top', dir: 'apps/top', deps: ['mid'], test: true },
    { name: 'nested', dir: 'apps/top/nested', deps: [], test: true },
    { name: 'alone', dir: 'apps/alone', deps: [], test: true }
  ]

  it('follows dependents through a package without tests', () => {
    expect(selectTests(['packages/base/a.ts'], workspace, {}).packages).toEqual(['base', 'top'])
  })

  it('gives a file to the innermost package', () => {
    expect(selectTests(['apps/top/nested/a.ts'], workspace, {}).packages).toEqual(['nested'])
  })

  it('selects a package whose declared test input changed, even an unread file', () => {
    const config: TurboConfig = { tasks: { 'alone#test': { inputs: ['$TURBO_DEFAULT$', '$TURBO_ROOT$/docs/api/**'] } } }
    expect(selectTests(['docs/api/a.md'], workspace, config).packages).toEqual(['alone'])
    expect(selectTests(['docs/other.md'], workspace, config).packages).toEqual([])
  })

  it('selects a package when what the folder it reads depends on changes', () => {
    // alone's tests read top's source, and top depends on base through mid
    const config: TurboConfig = { tasks: { 'alone#test': { inputs: ['$TURBO_ROOT$/apps/top/src/**'] } } }
    expect(selectTests(['packages/base/a.ts'], workspace, config).packages).toEqual(['alone', 'base', 'top'])
    // A glob that names no one package adds no dependency
    const wide: TurboConfig = { tasks: { 'alone#test': { inputs: ['$TURBO_ROOT$/apps/*/src/**'] } } }
    expect(selectTests(['packages/base/a.ts'], workspace, wide).packages).toEqual(['base', 'top'])
  })

  it('runs everything for a global dependency turbo.json names', () => {
    expect(selectTests(['tools/shared.ts'], workspace, { globalDependencies: ['tools/shared.ts'] }).all).toBe(true)
  })

  it('refuses test inputs declared for a package that does not exist', () => {
    expect(() => selectTests([], workspace, { tasks: { 'gone#test': { inputs: ['$TURBO_ROOT$/x/**'] } } })).toThrow(/gone/)
  })
})

it('reads the package globs from pnpm-workspace.yaml', () => {
  expect(workspaceGlobs('packages:\n  - apps/*\n  - \'packages/*/*\'\n  # tools\n  - scripts\n\ncatalog:\n  - not/a/package\n')).toEqual(['apps/*', 'packages/*/*', 'scripts'])
})
