import { describe, expect, it } from 'vitest'
import { catalogManifestSchema } from '@corral/contracts'
import type { Stories } from '#layers/ui/app/lib/stories'
import { catalogComponent, catalogManifest } from '../../shared/catalog'
import sample from './fixtures/SampleCard.stories'

const FILE = 'apps/web-ui/app/catalog/fixtures/SampleCard.stories.ts'
const stories = sample as Stories

describe('catalog manifest', () => {
  it('lists a story file as a component the contract accepts', () => {
    const props = [{ name: 'heading', type: 'string', default: null, description: '' }]
    const manifest = catalogManifest([{ file: FILE, stories }], () => props)

    expect(catalogManifestSchema.parse(manifest)).toEqual(manifest)
    expect(manifest.components).toEqual([{
      id: 'sample-card',
      title: 'SampleCard',
      group: 'Samples',
      source: 'apps/web-ui/app/catalog/fixtures/SampleCard.vue',
      notes: 'A card.',
      props,
      stories: [
        { id: 'plain', title: 'Plain', path: 'stories/sample-card/plain/index.html', props: { heading: 'Hello' } },
        { id: 'loud-with-body', title: 'Loud', path: 'stories/sample-card/loud-with-body/index.html', props: { heading: 'Hey', tone: 'loud' }, slot: 'Body text' }
      ]
    }])
  })

  it('keeps ids and viewer paths when the component is renamed, moved or retitled', () => {
    const before = catalogComponent({ file: FILE, stories })
    const after = catalogComponent({
      file: 'packages/other/Renamed.stories.ts',
      stories: { ...stories, title: 'Renamed', stories: { 'plain': { ...stories.stories.plain!, title: 'Default' }, 'loud-with-body': stories.stories['loud-with-body']! } }
    })

    expect(after.source).toBe('packages/other/Renamed.vue')
    expect(after.id).toBe(before.id)
    expect(after.stories.map(story => [story.id, story.path])).toEqual(before.stories.map(story => [story.id, story.path]))
  })

  it('writes the same manifest whatever order the files are found in', () => {
    const other = { file: 'apps/a/Other.stories.ts', stories: { ...stories, id: 'other' } }
    const one = catalogManifest([{ file: FILE, stories }, other])
    const two = catalogManifest([other, { file: FILE, stories }])

    expect(one).toEqual(two)
    expect(one.components.map(component => component.id)).toEqual(['other', 'sample-card'])
  })

  it('groups a component without a group by its folder, with no notes or props', () => {
    const { group: _group, notes: _notes, ...bare } = stories
    const component = catalogComponent({ file: FILE, stories: bare })

    expect(component).toMatchObject({ group: 'fixtures', notes: '', props: [] })
    expect(catalogManifestSchema.safeParse({ version: 1, components: [component] }).success).toBe(true)
  })

  it('refuses ids that are shared, unsafe in a path, or props JSON cannot carry', () => {
    expect(() => catalogManifest([{ file: FILE, stories }, { file: 'apps/a/Other.stories.ts', stories }])).toThrow('sample-card')
    expect(() => catalogComponent({ file: FILE, stories: { ...stories, id: '../up' } })).toThrow('../up')
    expect(() => catalogComponent({ file: FILE, stories: { ...stories, stories: { 'Has Space': stories.stories.plain! } } })).toThrow('Has Space')
    expect(() => catalogComponent({ file: FILE, stories: { ...stories, stories: { plain: { title: 'Plain', props: { onClick: () => undefined } } } } })).toThrow('plain')
    expect(() => catalogComponent({ file: FILE, stories: { ...stories, stories: { plain: { title: 'Plain', props: { at: new Date(0) } } } } })).toThrow('plain')
  })
})
