import { spawnSync } from 'node:child_process'
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { catalogManifestSchema } from '@corral/contracts'
import { catalogManifest, STORY_GLOB } from '../shared/catalog.ts'
import type { CatalogProp, StoryModule } from '../shared/catalog.ts'

// `pnpm --filter @corral/web-ui catalog` (D41): writes `catalog-dist/`, the
// static bundle `.corral/agents/designer.md` declares. The viewer is the web
// app generated on fixtures with the catalog as its root component
// (nuxt.config.ts); this adds one page per story and `catalog.json`.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(web, '../..')
const out = join(web, 'catalog-dist')

rmSync(out, { recursive: true, force: true })
const generate = spawnSync('pnpm', ['exec', 'nuxt', 'generate'], { cwd: web, stdio: 'inherit', env: { ...process.env, CORRAL_PROTOTYPE: '1', CORRAL_CATALOG: '1' } })
if (generate.status !== 0) process.exit(generate.status ?? 1)

// A story file is plain data around its component, so Node reads it with the
// component stubbed and the layer alias resolved, without compiling any Vue
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.vue')) return { url: 'corral-stub:vue', shortCircuit: true }
    const layer = /^#layers\/([a-z]+)\/(.+)$/.exec(specifier)
    if (!layer) return next(specifier, context)
    const root = layer[1] === 'ui' ? 'packages/frontend/ui' : `apps/${layer[1]}-ui`
    return next(pathToFileURL(join(repo, root, `${layer[2]}.ts`)).href, context)
  },
  load(url, context, next) {
    if (url === 'corral-stub:vue') return { format: 'module', source: 'export default {}', shortCircuit: true }
    return next(url, context)
  }
})

const modules: StoryModule[] = []
for (const file of globSync(STORY_GLOB, { cwd: repo })) {
  const { default: stories } = await import(pathToFileURL(join(repo, file)).href) as { default: StoryModule['stories'] }
  if (!stories?.id || !stories.stories) throw new Error(`${file}: default-export defineStories({ id, title, component, stories })`)
  modules.push({ file: file.replaceAll('\\', '/'), stories })
}

const manifest = catalogManifestSchema.parse(catalogManifest(modules, await propsReader()))

// A story's page is the viewer's own page, three folders down: the same
// assets by relative path, and a meta tag naming the story to render
// Written into each page, because a page without an icon sends the browser to
// the host's root for one, and the viewer has no shell to add it
const icon = (root: string) => `<link rel="icon" href="${root}favicon.ico">`
const index = readFileSync(join(out, 'index.html'), 'utf8')
if (!index.includes('"./_nuxt/') || !index.includes('cdnURL:"./"')) throw new Error('The viewer\'s index.html no longer loads its assets by relative path')
for (const component of manifest.components) {
  for (const story of component.stories) {
    const page = index
      .replaceAll('"./_nuxt/', '"../../../_nuxt/')
      .replace('cdnURL:"./"', 'cdnURL:"../../../"')
      .replace('<head>', `<head><meta name="corral-story" content="${component.id}/${story.id}">${icon('../../../')}`)
    mkdirSync(dirname(join(out, story.path)), { recursive: true })
    writeFileSync(join(out, story.path), page)
  }
}
writeFileSync(join(out, 'index.html'), index.replace('<head>', `<head>${icon('./')}`))
writeFileSync(join(out, 'catalog.json'), `${JSON.stringify(manifest, null, 2)}\n`)
const stories = manifest.components.reduce((count, component) => count + component.stories.length, 0)
console.log(`Catalog: ${manifest.components.length} components, ${stories} stories in ${out}`)

// The props table, from each component's own types. The catalog is still
// worth having without it, so a component that can't be read lists none.
async function propsReader(): Promise<(source: string) => CatalogProp[]> {
  try {
    const { createChecker } = await import('vue-component-meta')
    const checker = createChecker(join(web, '.nuxt/tsconfig.app.json'), { noDeclarations: true })
    return (source) => {
      try {
        return checker.getComponentMeta(join(repo, source)).props.filter(prop => !prop.global).map(prop => ({
          name: prop.name, type: prop.type.replace(/ \| undefined$/, ''), default: prop.default === undefined || prop.default === 'undefined' ? null : prop.default, description: prop.description
        }))
      } catch (error) {
        console.warn(`No props table for ${source}: ${error instanceof Error ? error.message : String(error)}`)
        return []
      }
    }
  } catch (error) {
    console.warn(`No props tables: ${error instanceof Error ? error.message : String(error)}`)
    return () => []
  }
}
