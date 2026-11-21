// Library's places (docs/library.md §The Library module)
export const LIBRARY_PATH = '/library'

export const LIBRARY_SECTIONS = [
  { label: 'Pages', icon: 'i-hugeicons-book-open-01', to: LIBRARY_PATH, exact: true },
  { label: 'Sources', icon: 'i-hugeicons-database-sync', to: `${LIBRARY_PATH}/sources`, exact: false },
  { label: 'Reads', icon: 'i-hugeicons-analytics-01', to: `${LIBRARY_PATH}/reads`, exact: false }
] as const

// A page's own URL; its path keeps its folders
export const libraryPagePath = (path: string) => `${LIBRARY_PATH}/p/${path}`
