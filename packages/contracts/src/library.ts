import { z } from 'zod'

// Library, the living documentation store (D38, docs/library.md): what its
// API and the Library module of the web app exchange

export const LIBRARY_SECTION_STATUSES = ['established', 'in_progress', 'proposed', 'superseded'] as const
export type LibrarySectionStatus = typeof LIBRARY_SECTION_STATUSES[number]

export const LIBRARY_READ_TOOLSET = 'library.read'
export const LIBRARY_CURATE_TOOLSET = 'library.curate'

export interface LibrarySectionView {
  heading: string
  body: string
  status: LibrarySectionStatus
  sources: string[]
}

// A staged item as a page names it
export interface LibraryItemRef {
  id: string
  kind: string
  title: string
  url: string | null
  state: string | null
}

export interface LibraryPageSummary {
  path: string
  title: string
  summary: string
  revision: number
  updatedAt: string
  // How many of its sections have each status
  statuses: Partial<Record<LibrarySectionStatus, number>>
}

export interface LibraryRevision {
  revision: number
  change: string
  reason: string
  turnId: string | null
  createdAt: string
}

export interface LibraryPage extends LibraryPageSummary {
  sections: LibrarySectionView[]
  // The items its sections name, by id
  items: Record<string, LibraryItemRef>
  revisions: LibraryRevision[]
}

export interface LibrarySearchHit {
  path: string
  title: string
  summary: string
  rank: number
}

export interface LibrarySource {
  id: string
  kind: string
  repository: string
  branch: string
  lastSyncedAt: string | null
  lastError: string | null
  items: { pending: number, absorbed: number, discarded: number }
}

export interface LibraryStagedItem extends LibraryItemRef {
  sourceKind: string
  repository: string
  status: 'pending' | 'absorbed' | 'discarded'
  note: string | null
  stagedAt: string
  processedAt: string | null
}

export interface LibraryTurn {
  id: string
  state: 'running' | 'ended'
  repository: string
  itemCount: number
  summary: string | null
  error: string | null
  startedAt: string
  endedAt: string | null
}

export interface LibraryRead {
  id: string
  // Who read: a run's app and role, or an MCP token's name and client
  reader: string
  tool: string
  query: string | null
  path: string | null
  results: { path: string, rank: number }[]
  ok: boolean
  helpful: boolean | null
  note: string | null
  createdAt: string
}

export interface LibraryStatus {
  sources: LibrarySource[]
  turns: LibraryTurn[]
  // A sync in progress
  syncing: boolean
}

export const addLibrarySourceInput = z.object({
  repository: z.string().trim().regex(/^[A-Za-z0-9-]+\/[\w.-]+$/, 'owner/name on GitHub')
})
export type AddLibrarySourceInput = z.infer<typeof addLibrarySourceInput>
