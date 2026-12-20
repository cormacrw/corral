import type { Tone } from '#layers/ui/app/lib/tone'
import type { DesignProject, DesignSessionSummary } from '#layers/design/app/queries/types'

// What a project's catalog page shows in place of, or above, its components
export type CatalogState = 'not_set_up' | 'first_build' | 'first_build_failed' | 'empty' | 'ready'
export function catalogState(project: DesignProject): CatalogState {
  if (project.setup === 'not_set_up') return 'not_set_up'
  if (!project.catalog) return project.build?.status === 'failed' ? 'first_build_failed' : 'first_build'
  return project.components === 0 ? 'empty' : 'ready'
}

export function projectStatus(project: DesignProject): { label: string, color: Tone, icon: string, spin?: boolean } {
  if (project.setup === 'not_set_up') return { label: 'Not set up', color: 'neutral', icon: 'i-hugeicons-settings-02' }
  if (project.build?.status === 'failed') return { label: 'Build failed', color: 'error', icon: 'i-hugeicons-alert-circle' }
  if (project.build) return { label: project.build.status === 'queued' ? 'Build queued' : 'Building', color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  return { label: 'Up to date', color: 'success', icon: 'i-hugeicons-checkmark-circle-02' }
}

export function sessionStatus(session: DesignSessionSummary): { label: string, color: Tone, icon: string, spin?: boolean } {
  if (session.status === 'queued') return { label: 'Queued', color: 'neutral', icon: 'i-hugeicons-clock-01' }
  if (session.status === 'running') return { label: `${session.designer} is working`, color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  if (session.status === 'rebuilding') return { label: 'Rebuilding preview', color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  if (session.latestVersion && !session.changedSinceVersion) return { label: `v${session.latestVersion.number} sent to Factory`, color: 'success', icon: 'i-hugeicons-sent' }
  if (session.latestVersion) return { label: `Changed since v${session.latestVersion.number}`, color: 'warning', icon: 'i-hugeicons-edit-02' }
  return { label: 'Open', color: 'neutral', icon: 'i-hugeicons-bubble-chat' }
}

export function timeAgo(iso: string | null): string {
  if (!iso) return ''
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`
  return `${Math.round(minutes / 60 / 24)}d ago`
}
