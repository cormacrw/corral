// Library, the living documentation store (D38, docs/library.md): what its
// API and the Library module of the web app exchange

export const LIBRARY_SECTION_STATUSES = ['established', 'in_progress', 'proposed', 'superseded'] as const
export type LibrarySectionStatus = typeof LIBRARY_SECTION_STATUSES[number]

export const LIBRARY_READ_TOOLSET = 'library.read'
export const LIBRARY_CURATE_TOOLSET = 'library.curate'

// The runner note telling an agent with the Library's read tools to reach
// for them first whenever it needs to know about a project or its development
export const LIBRARY_FIRST_NOTE = '- Start every investigation in the Library. It is where to look first for anything about a project or its development: how its code works and why, its architecture, conventions, decisions and work in flight. Search it with `library_search` (across projects, or one project by the key `library_list` gives) and read hits with `library_read` before searching the repository. Go to the repository\'s docs and code for what the Library doesn\'t answer, or to check the exact code you will change. When the Library had nothing, or a page was wrong or out of date, say so with `library_feedback`.'

// Whether a turn's tools include the Library's reading tools
export const hasLibraryTools = (tools: readonly { name: string }[] | undefined): boolean => tools?.some(t => t.name === 'library_search') ?? false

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

// A project's documentation, filed under its key; pages with no project
// are the Library's top level, for what spans projects
export interface LibraryProject {
  key: string
  name: string
  repository: string
  pages: number
  statuses: Partial<Record<LibrarySectionStatus, number>>
}

export interface LibraryPageSummary {
  // Null: a top-level page
  project: string | null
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
  project: string | null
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

// The Library dashboard (docs/library.md §The Library module): how big the
// Library is, how it's read, and how it has grown, over a window of days
export const LIBRARY_DASHBOARD_WINDOWS = [7, 30, 90] as const
export type LibraryDashboardWindow = typeof LIBRARY_DASHBOARD_WINDOWS[number]

export interface LibraryDashboard {
  days: LibraryDashboardWindow
  pages: number
  sections: number
  words: number
  bytes: number
  statuses: Record<LibrarySectionStatus, number>
  // Where the words are, by project (null: the top level), largest first
  projects: { project: string | null, name: string, pages: number, words: number }[]
  // Reads by agents other than the librarian
  reads: {
    total: number
    // This window, and the one before it, for the change
    window: number
    previous: number
    searches: number
    // Searches whose hits were only loose matches, or none
    emptySearches: number
    // One entry per day of the window, oldest first
    byDay: { date: string, inCorral: number, outside: number }[]
    // Searches on each day of the window, oldest first: those that found
    // something and those that found nothing (which add up to emptySearches)
    searchesByDay: { date: string, answered: number, unanswered: number }[]
  }
  mostRead: { project: string | null, path: string, title: string | null, reads: number }[]
  searchesThatFoundNothing: { query: string, times: number }[]
  // Pages on each day of the window, oldest first
  growth: { date: string, pages: number }[]
  staged: { pending: number, absorbed: number, discarded: number }
  librarianTurns: number
}

export interface LibraryStatus {
  sources: LibrarySource[]
  turns: LibraryTurn[]
  // A sync in progress
  syncing: boolean
}
