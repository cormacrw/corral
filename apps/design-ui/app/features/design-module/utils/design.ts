import type { DesignComponentSummary, DesignProject } from '@corral/contracts'
import type { Tone } from '#layers/ui/app/lib/tone'
import { isBuilding } from '#layers/design/app/queries/design'

// What a project's catalog page shows in place of, or above, its components
export type CatalogState = 'not_set_up' | 'first_build' | 'first_build_failed' | 'empty' | 'ready'
export function catalogState(project: DesignProject): CatalogState {
  if (project.setup === 'not_set_up') return 'not_set_up'
  if (!project.catalog) return project.build?.status === 'failed' ? 'first_build_failed' : 'first_build'
  return project.components === 0 ? 'empty' : 'ready'
}

export interface ProjectStatus { key: 'up_to_date' | 'building' | 'failed' | 'not_set_up', label: string, color: Tone, icon: string, spin?: boolean }

// A project's one badge: Up to date, Building, Build failed or Not set up
export function projectStatus(project: DesignProject): ProjectStatus {
  if (project.setup === 'not_set_up') return { key: 'not_set_up', label: 'Not set up', color: 'neutral', icon: 'i-hugeicons-settings-02' }
  if (project.build?.status === 'failed') return { key: 'failed', label: 'Build failed', color: 'error', icon: 'i-hugeicons-alert-circle' }
  if (isBuilding(project)) return { key: 'building', label: 'Building', color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  if (!project.catalog) return { key: 'building', label: 'Building', color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  return { key: 'up_to_date', label: 'Up to date', color: 'success', icon: 'i-hugeicons-checkmark-circle-02' }
}

// Rebuild is offered only once the project declares a catalog build, and not
// while one is already queued or running
export const showsRebuild = (project: DesignProject) => project.setup === 'declared'
export const canRebuild = (project: DesignProject) => showsRebuild(project) && !isBuilding(project)

// The catalog's components whose title, group or source path holds the
// search, grouped by `group` in the manifest's order
export function catalogGroups(components: DesignComponentSummary[], search: string): { name: string, components: DesignComponentSummary[] }[] {
  const words = search.trim().toLowerCase()
  const byGroup = new Map<string, DesignComponentSummary[]>()
  for (const component of components) {
    if (words && !`${component.title}\n${component.group}\n${component.source}`.toLowerCase().includes(words)) continue
    const list = byGroup.get(component.group)
    if (list) list.push(component)
    else byGroup.set(component.group, [component])
  }
  return [...byGroup].map(([name, components]) => ({ name, components }))
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
