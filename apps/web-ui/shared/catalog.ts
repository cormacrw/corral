import type { CatalogComponent, CatalogManifest } from '@corral/contracts'
import type { Stories } from '#layers/ui/app/lib/stories'

// The catalog (D41) from Corral's story files. Shared by the build script,
// which writes `catalog.json` from it, and the viewer, which renders it, so
// both agree on ids, groups and paths.

// Relative to the repository root, as `.corral/agents/designer.md` declares it
export const STORY_GLOB = '{apps/factory-ui,packages/frontend/ui}/app/**/*.stories.ts'
const STORY_FILE = /\.stories\.ts$/
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// One page per story, so the Design module can frame a story by its path alone
export const storyPath = (componentId: string, storyId: string) => `stories/${componentId}/${storyId}/index.html`

export type CatalogProp = CatalogComponent['props'][number]
export interface StoryModule { file: string, stories: Stories }

// `file` is the story file's path from the repository root
export function catalogComponent({ file, stories }: StoryModule, props: CatalogProp[] = []): CatalogComponent {
  if (!STORY_FILE.test(file)) throw new Error(`${file}: a story file is named <Component>.stories.ts`)
  const ids = [stories.id, ...Object.keys(stories.stories)]
  const bad = ids.find(id => !ID.test(id))
  if (bad !== undefined) throw new Error(`${file}: id ${JSON.stringify(bad)} must be lower-case words joined by hyphens`)
  const source = file.replace(STORY_FILE, '.vue')
  return {
    id: stories.id,
    title: stories.title,
    group: stories.group ?? source.split('/').at(-2) ?? '',
    source,
    notes: stories.notes ?? '',
    props,
    stories: Object.entries(stories.stories).map(([id, story]) => ({
      id,
      title: story.title,
      path: storyPath(stories.id, id),
      props: plainProps(file, id, story.props),
      ...(story.slots?.default !== undefined && { slot: story.slots.default })
    }))
  }
}

// In file order, so a rebuild of the same commit writes the same manifest
export function catalogManifest(modules: StoryModule[], propsOf: (source: string) => CatalogProp[] = () => []): CatalogManifest {
  const components = modules.toSorted((a, b) => a.file < b.file ? -1 : 1).map((module) => {
    const component = catalogComponent(module)
    return { ...component, props: propsOf(component.source) }
  })
  const seen = new Map<string, string>()
  for (const { id, source } of components) {
    const first = seen.get(id)
    if (first) throw new Error(`Component id ${JSON.stringify(id)} is used by both ${first} and ${source}`)
    seen.set(id, source)
  }
  return { version: 1, components }
}

// The manifest is JSON and the viewer renders from the same file, so a prop
// that JSON can't carry (a function, a Date) would show one thing and list another
function plainProps(file: string, storyId: string, props: Record<string, unknown>): Record<string, unknown> {
  const plain = JSON.parse(JSON.stringify(props)) as Record<string, unknown>
  if (!sameJson(props, plain)) throw new Error(`${file}: story ${JSON.stringify(storyId)} has props that aren't plain JSON`)
  return plain
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === null || typeof a !== 'object') return a === b
  if (b === null || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  if (!Array.isArray(a) && Object.getPrototypeOf(a) !== Object.prototype) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}
