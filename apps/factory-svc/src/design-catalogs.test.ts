import type { DesignCatalog, DesignProject } from '@corral/contracts'
import type { GitHubReader } from '@corral/design-svc'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeRunner, type CatalogBuildJob } from './fake-runner.ts'
import { createTestApp, type TestApp } from './test-app.ts'

// One ustar archive of regular files, as `tar -cf` writes a folder
function tar(files: Record<string, string>): string {
  const blocks: Buffer[] = []
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write('0000644\0', 100)
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write('        ', 148)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write(`${header.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]).toString('base64')
}

const manifest = (title = 'Button') => JSON.stringify({
  version: 1,
  components: [{ id: 'button', title, group: 'Forms', source: 'src/Button.vue', notes: '', props: [], stories: [{ id: 'primary', title: 'Primary', path: 'stories/button-primary.html', props: {} }] }]
})
const bundle = (title?: string) => tar({ 'index.html': '<h1>Catalog</h1>', 'catalog.json': manifest(title), 'stories/button-primary.html': '<button>Go</button>' })
const DECLARED = 'Docs\n\n```corral-catalog\nstories: src/**/*.stories.ts\ncommand: pnpm catalog\nfolder: dist/catalog\n```\n'
const sha = (n: number) => String(n).repeat(40).slice(0, 40)

// GitHub as a runner's gh would answer Design: each repository's head and docs
function fakeGitHub() {
  const repos = new Map<string, { head: string, docs: Record<string, string> }>()
  const github: GitHubReader = {
    canRead: () => true,
    async read(path) {
      const [, repository, rest] = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path)!
      const repo = repos.get(repository!)
      if (!repo) throw new Error('HTTP 404')
      if (rest!.startsWith('commits/')) return { sha: repo.head, commit: { message: `Commit ${repo.head.slice(0, 4)}\n\nbody` } }
      if (rest!.startsWith('commits?')) return [{ sha: repo.head, commit: { committer: { date: '2026-12-01T10:00:00Z' }, author: null } }]
      const file = /^contents\/(.+)\?ref=/.exec(rest!)?.[1]
      const text = file ? repo.docs[file] : undefined
      if (text === undefined) throw new Error('HTTP 404: Not Found')
      return { content: Buffer.from(text).toString('base64'), encoding: 'base64' }
    }
  }
  return { repos, github }
}

let app: TestApp
let runner: FakeRunner
let gh: ReturnType<typeof fakeGitHub>

beforeEach(async () => {
  gh = fakeGitHub()
  app = await createTestApp('pglite', { listen: true, designGitHub: gh.github })
  runner = await FakeRunner.connect(app.server!.url)
})
afterEach(async () => {
  runner.close()
  await app.close()
})

const design = () => app.design!
const json = async <T>(method: string, path: string) => await (await app.request(method, path)).json() as T
const projectOf = async (key: string) => (await json<DesignProject[]>('GET', '/api/design/projects')).find(p => p.key === key)!

async function declaredProject(head = sha(1)) {
  const project = await app.createProject()
  gh.repos.set(project.repository!, { head, docs: { 'CLAUDE.md': DECLARED } })
  return project
}

// Reads every default branch, then waits for the builds that follow to be placed
const tick = () => void (app.clock.now = new Date(app.clock.now.getTime() + 1000))

async function refresh() {
  tick()
  await design().refresh()
  await design().idle()
}

async function nextBuild(count: number): Promise<CatalogBuildJob> {
  await expect.poll(() => runner.catalogBuilds.length).toBe(count)
  return runner.catalogBuilds[count - 1]!
}

async function answer(job: CatalogBuildJob, build: { status: 'succeeded', bundle: { dataBase64: string }, log: string } | { status: 'failed', error: string, log: string }, from = runner) {
  tick()
  from.sendDesign({ type: 'job.result', result: { kind: 'catalog_build', buildId: job.buildId, build } })
  await expect.poll(async () => {
    await design().idle()
    const [row] = await app.db.query.designCatalogBuilds.findMany({ where: (b, { eq }) => eq(b.id, job.buildId) })
    return row?.status
  }).not.toBe('building')
}

describe('Design catalogs (D41)', () => {
  it('reads a project with no declaration as not set up and never builds it', async () => {
    const project = await app.createProject()
    gh.repos.set(project.repository!, { head: sha(1), docs: { 'CLAUDE.md': 'No catalog here' } })
    await refresh()

    const view = await projectOf(project.slug)
    expect(view).toMatchObject({ setup: 'not_set_up', declaration: null, catalog: null, build: null })
    const rebuild = await app.request('POST', `/api/design/projects/${project.slug}/builds`)
    expect(rebuild.status).toBe(409)
    expect((await rebuild.json() as { error: { code: string } }).error.code).toBe('not_set_up')
    await design().idle()
    expect(runner.catalogBuilds).toEqual([])
    expect(await app.db.query.designCatalogBuilds.findMany()).toEqual([])
  })

  it('places one build per branch move on a runner taking design, and skips to the newest commit', async () => {
    const pmOnly = await FakeRunner.connect(app.server!.url, [], 'pm-only', { roles: ['pm'] })
    const project = await declaredProject()
    await refresh()
    const first = await nextBuild(1)
    expect(first).toMatchObject({ kind: 'catalog_build', repository: project.repository, commit: sha(1), declaration: { command: 'pnpm catalog', folder: 'dist/catalog', declaredIn: 'CLAUDE.md' } })
    expect(pmOnly.catalogBuilds).toEqual([])
    expect((await projectOf(project.slug)).build).toMatchObject({ status: 'building', commit: sha(1), runner: 'r1' })

    // The branch moves twice while the first build runs: nothing more is placed yet
    gh.repos.get(project.repository!)!.head = sha(2)
    await refresh()
    gh.repos.get(project.repository!)!.head = sha(3)
    await refresh()
    await refresh()
    expect(runner.catalogBuilds).toHaveLength(1)
    // Rebuild is refused while one is running
    expect((await app.request('POST', `/api/design/projects/${project.slug}/builds`)).status).toBe(409)

    await answer(first, { status: 'succeeded', bundle: { dataBase64: bundle() }, log: 'built' })
    const second = await nextBuild(2)
    expect(second.commit).toBe(sha(3))
    await answer(second, { status: 'succeeded', bundle: { dataBase64: bundle() }, log: 'built' })
    await refresh()
    expect(runner.catalogBuilds).toHaveLength(2)
    expect((await projectOf(project.slug))).toMatchObject({ catalog: { commit: sha(3), status: 'succeeded' }, build: null })
    pmOnly.close()
  })

  it('makes a successful upload the current catalog and keeps it through failures', async () => {
    const project = await declaredProject()
    await refresh()
    await answer(await nextBuild(1), { status: 'succeeded', bundle: { dataBase64: bundle() }, log: 'built 1 component' })

    const catalog = await json<DesignCatalog>('GET', `/api/design/projects/${project.slug}/catalog`)
    expect(catalog.project).toMatchObject({ setup: 'declared', components: 1, catalog: { commit: sha(1), log: 'built 1 component' }, build: null })
    expect(catalog.components).toMatchObject([{ id: 'button', source: 'src/Button.vue', stories: 1, origin: { commit: sha(1), mergedAt: '2026-12-01T10:00:00.000Z' } }])
    const component = await json<{ stories: { path: string }[] }>('GET', `/api/design/projects/${project.slug}/components/button`)
    expect(component.stories[0]!.path).toBe('stories/button-primary.html')

    const refused: [string, Parameters<typeof answer>[1], string][] = [
      ['the build failed', { status: 'failed', error: 'pnpm catalog exited with 1', log: 'boom' }, 'exited with 1'],
      ['the archive is truncated', { status: 'succeeded', bundle: { dataBase64: Buffer.from('not a tar archive').toString('base64') }, log: 'packed' }, 'archive is invalid'],
      ['there is no root index.html', { status: 'succeeded', bundle: { dataBase64: tar({ 'catalog.json': manifest() }) }, log: 'packed' }, 'index.html'],
      ['the manifest is invalid', { status: 'succeeded', bundle: { dataBase64: tar({ 'index.html': 'x', 'catalog.json': '{"version":2,"components":[]}' }) }, log: 'packed' }, 'catalog.json is invalid']
    ]
    let builds = 1
    for (const [why, result, error] of refused) {
      gh.repos.get(project.repository!)!.head = sha(++builds)
      await refresh()
      await answer(await nextBuild(builds), result)
      const view = await projectOf(project.slug)
      expect(view.catalog, why).toMatchObject({ commit: sha(1), status: 'succeeded' })
      expect(view.build, why).toMatchObject({ status: 'failed', commit: sha(builds), log: result.log })
      expect(view.build!.error, why).toContain(error)
    }
    // The failed commit is not built again until the branch moves or someone asks
    await refresh()
    expect(runner.catalogBuilds).toHaveLength(builds)
    expect((await app.request('POST', `/api/design/projects/${project.slug}/builds`)).status).toBe(201)
    await answer(await nextBuild(builds + 1), { status: 'succeeded', bundle: { dataBase64: bundle('Button 2') }, log: 'built' })
    expect(await projectOf(project.slug)).toMatchObject({ catalog: { commit: sha(builds) }, build: null })
  })

  it('shows a first build that failed with no catalog', async () => {
    const project = await declaredProject()
    await refresh()
    await answer(await nextBuild(1), { status: 'failed', error: 'No stories found', log: 'pnpm catalog\n0 stories' })
    expect(await projectOf(project.slug)).toMatchObject({ setup: 'declared', catalog: null, components: 0, build: { status: 'failed', error: 'No stories found', log: 'pnpm catalog\n0 stories' } })
    expect((await app.request('GET', `/api/design/projects/${project.slug}/catalog/`)).status).toBe(404)
  })

  it('refuses a bundle for a build that is no longer the project\'s latest', async () => {
    const project = await declaredProject()
    await refresh()
    const stale = await nextBuild(1)
    // Its runner goes away, so Design gives the build up; a newer one is placed elsewhere
    const other = await FakeRunner.connect(app.server!.url, [], 'r2')
    runner.close()
    await expect.poll(async () => (await projectOf(project.slug)).build?.status).toBe('failed')
    gh.repos.get(project.repository!)!.head = sha(2)
    await refresh()
    await expect.poll(() => other.catalogBuilds.length).toBe(1)

    // The old build uploads after all, from its runner's new connection and from the new runner
    runner = await FakeRunner.connect(app.server!.url)
    for (const from of [runner, other]) {
      from.sendDesign({ type: 'job.result', result: { kind: 'catalog_build', buildId: stale.buildId, build: { status: 'succeeded', bundle: { dataBase64: bundle('Stale') }, log: 'late' } } })
    }
    await answer(other.catalogBuilds[0]!, { status: 'succeeded', bundle: { dataBase64: bundle('Fresh') }, log: 'built' }, other)
    const catalog = await json<DesignCatalog>('GET', `/api/design/projects/${project.slug}/catalog`)
    expect(catalog.project.catalog).toMatchObject({ id: other.catalogBuilds[0]!.buildId, commit: sha(2) })
    expect(catalog.components[0]!.title).toBe('Fresh')
    const [old] = await app.db.query.designCatalogBuilds.findMany({ where: (b, { eq }) => eq(b.id, stale.buildId) })
    expect(old).toMatchObject({ status: 'failed', bundleBlob: null })
    other.close()
  })

  it('serves bundle files sandboxed, with no network', async () => {
    const project = await declaredProject()
    await refresh()
    await answer(await nextBuild(1), { status: 'succeeded', bundle: { dataBase64: bundle() }, log: '' })

    for (const [path, body] of [['', '<h1>Catalog</h1>'], ['stories/button-primary.html', '<button>Go</button>']] as const) {
      const res = await app.request('GET', `/api/design/projects/${project.slug}/catalog/${path}`)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(body)
      const csp = res.headers.get('content-security-policy')!
      expect(csp.split('; ')).toEqual(expect.arrayContaining(['sandbox allow-scripts', 'connect-src \'none\'', 'default-src \'none\'']))
      expect(csp).not.toContain('allow-same-origin')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    }
    for (const path of ['missing.js', '..%2F..%2Fetc%2Fpasswd']) {
      const res = await app.request('GET', `/api/design/projects/${project.slug}/catalog/${path}`)
      expect(res.status).toBe(404)
      expect(res.headers.get('content-security-policy')).toContain('sandbox allow-scripts')
    }
  })
})
