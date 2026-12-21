import { describe, expect, it } from 'vitest'
import type { DesignCatalogBuild, DesignComponentSummary, DesignProject } from '@corral/contracts'
import { catalogInterval, projectsInterval, BUILD_POLL_MS } from '#layers/design/app/queries/design'
import { canRebuild, catalogGroups, catalogState, projectStatus, showsRebuild } from './design'

const build = (status: DesignCatalogBuild['status']): DesignCatalogBuild => ({
  id: `b-${status}`, status, commit: 'abc1234', commitTitle: 'A commit', taskRef: null, runner: null,
  startedAt: '2026-01-01T00:00:00Z', finishedAt: null, error: null, log: null
})
const project = (patch: Partial<DesignProject> = {}): DesignProject => ({
  key: 'p', name: 'P', repository: 'acme/p', defaultBranch: 'main', setup: 'declared',
  declaration: { stories: 'src/**/*.stories.ts', command: 'pnpm catalog', folder: 'dist', declaredIn: 'CLAUDE.md' },
  catalog: build('succeeded'), build: null, components: 3, openSessions: 0, ...patch
})
const component = (id: string, group: string, source: string): DesignComponentSummary => ({
  id, title: id, group, source, stories: 1, openSessions: 0,
  origin: { commit: 'abc1234', mergedAt: '2026-01-01T00:00:00Z', taskRef: null, taskTitle: null, version: null }
})

describe('projectStatus', () => {
  it('gives each catalog state its one badge', () => {
    expect(projectStatus(project()).key).toBe('up_to_date')
    expect(projectStatus(project({ build: build('queued') })).key).toBe('building')
    expect(projectStatus(project({ build: build('building') })).key).toBe('building')
    expect(projectStatus(project({ catalog: null, build: build('building') })).key).toBe('building')
    expect(projectStatus(project({ build: build('failed') })).key).toBe('failed')
    expect(projectStatus(project({ catalog: null, build: build('failed') })).key).toBe('failed')
    expect(projectStatus(project({ setup: 'not_set_up', declaration: null, catalog: null })).key).toBe('not_set_up')
  })
})

describe('catalogState', () => {
  it('tells what the catalog page shows', () => {
    expect(catalogState(project())).toBe('ready')
    expect(catalogState(project({ components: 0 }))).toBe('empty')
    expect(catalogState(project({ catalog: null, build: build('building') }))).toBe('first_build')
    expect(catalogState(project({ catalog: null, build: build('failed') }))).toBe('first_build_failed')
    expect(catalogState(project({ setup: 'not_set_up', catalog: null }))).toBe('not_set_up')
    // A failed build over an earlier catalog still shows that catalog
    expect(catalogState(project({ build: build('failed') }))).toBe('ready')
  })
})

describe('Rebuild', () => {
  it('is hidden when the project declares no catalog build', () => {
    expect(showsRebuild(project({ setup: 'not_set_up', catalog: null }))).toBe(false)
    expect(canRebuild(project({ setup: 'not_set_up', catalog: null }))).toBe(false)
  })
  it('is disabled while a build is queued or running', () => {
    expect(canRebuild(project({ build: build('queued') }))).toBe(false)
    expect(canRebuild(project({ build: build('building') }))).toBe(false)
  })
  it('is offered when the catalog is current or its last build failed', () => {
    expect(canRebuild(project())).toBe(true)
    expect(canRebuild(project({ build: build('failed') }))).toBe(true)
  })
})

describe('catalogGroups', () => {
  const components = [
    component('Button', 'Actions', 'src/actions/Button.vue'),
    component('TextField', 'Forms', 'src/forms/TextField.vue'),
    component('MenuButton', 'Actions', 'src/actions/menus/MenuButton.vue')
  ]
  const ids = (search: string) => catalogGroups(components, search).map(g => [g.name, g.components.map(c => c.id)])

  it('groups every component when there is no search', () => {
    expect(ids('  ')).toEqual([['Actions', ['Button', 'MenuButton']], ['Forms', ['TextField']]])
  })
  it('matches the title, the group and the source path, ignoring case', () => {
    expect(ids('textfield')).toEqual([['Forms', ['TextField']]])
    expect(ids('ACTIONS')).toEqual([['Actions', ['Button', 'MenuButton']]])
    expect(ids('menus/')).toEqual([['Actions', ['MenuButton']]])
  })
  it('leaves nothing when nothing matches', () => {
    expect(ids('chart')).toEqual([])
  })
})

describe('polling', () => {
  it('polls every 2 s only while a build is queued or running', () => {
    expect(catalogInterval({ project: project({ build: build('building') }), components: [] })).toBe(BUILD_POLL_MS)
    expect(catalogInterval({ project: project({ build: build('queued') }), components: [] })).toBe(BUILD_POLL_MS)
    expect(catalogInterval({ project: project({ build: build('failed') }), components: [] })).toBeGreaterThan(BUILD_POLL_MS)
    expect(catalogInterval({ project: project(), components: [] })).toBeGreaterThan(BUILD_POLL_MS)
    expect(projectsInterval([project(), project({ build: build('building') })])).toBe(BUILD_POLL_MS)
    expect(projectsInterval([project()])).toBeGreaterThan(BUILD_POLL_MS)
  })
})
