import type { LibraryPageSummary, LibrarySectionStatus } from '@corral/contracts'
import type { Tone } from '#layers/ui/app/lib/tone'

// How a section's status reads (D38): what the default branch does, what's
// being built, what's planned, what's no longer true
export const SECTION_STATUS: Record<LibrarySectionStatus, { label: string, tone: Tone, hint: string }> = {
  established: { label: 'Established', tone: 'success', hint: 'What the code on the default branch does' },
  in_progress: { label: 'In progress', tone: 'warning', hint: 'In an open pull request, not merged yet' },
  proposed: { label: 'Proposed', tone: 'info', hint: 'Planned or discussed, not started' },
  superseded: { label: 'Superseded', tone: 'neutral', hint: 'No longer true' }
}

export const SOURCE_KIND: Record<string, { label: string, icon: string }> = {
  github_prs: { label: 'Pull requests', icon: 'i-hugeicons-git-pull-request' },
  code: { label: 'Code', icon: 'i-hugeicons-source-code' }
}

// Pages by their top folder, a page at the top level in its own group
export function pageFolders(pages: readonly LibraryPageSummary[]): { folder: string, pages: LibraryPageSummary[] }[] {
  const folders = new Map<string, LibraryPageSummary[]>()
  for (const page of pages) {
    const folder = page.path.includes('/') ? page.path.split('/')[0]! : ''
    folders.set(folder, [...folders.get(folder) ?? [], page])
  }
  return [...folders].sort(([a], [b]) => a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)).map(([folder, pages]) => ({ folder, pages }))
}

// A folder's name as a heading; a two-letter one (ui, ci) reads as an acronym
export function folderLabel(folder: string): string {
  if (!folder) return 'Start here'
  if (folder.length <= 2) return folder.toUpperCase()
  return folder.replaceAll('-', ' ').replace(/^./, c => c.toUpperCase())
}
