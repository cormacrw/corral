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
    let list = folders.get(folder)
    if (!list) {
      list = []
      folders.set(folder, list)
    }
    list.push(page)
  }
  return [...folders].sort(([a], [b]) => a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)).map(([folder, pages]) => ({ folder, pages }))
}

// A folder's or page's path name as a label; a two-letter one (ui, ci)
// reads as an acronym, and hyphens as spaces
export function folderLabel(folder: string): string {
  if (!folder) return 'Start here'
  if (folder.length <= 2) return folder.toUpperCase()
  return folder.replaceAll('-', ' ').replace(/^./, c => c.toUpperCase())
}

// The docs as a tree: folders nested by path, any depth, with pages as
// leaves. A page whose path is also a folder (architecture, and
// architecture/stable) becomes that folder's own page. Within a folder,
// pages come before subfolders, an overview first, then by title.
export interface LibraryTreeFolder {
  kind: 'folder'
  // Its path in the project, e.g. architecture/stable
  path: string
  name: string
  page: LibraryPageSummary | null
  children: LibraryTreeNode[]
}
export interface LibraryTreePage {
  kind: 'page'
  page: LibraryPageSummary
}
export type LibraryTreeNode = LibraryTreeFolder | LibraryTreePage

const FIRST = new Set(['overview', 'index', 'readme', 'start-here'])

export function pageTree(pages: readonly LibraryPageSummary[]): LibraryTreeNode[] {
  const root: LibraryTreeFolder = { kind: 'folder', path: '', name: '', page: null, children: [] }
  const folders = new Map<string, LibraryTreeFolder>([['', root]])
  const folder = (path: string): LibraryTreeFolder => {
    const found = folders.get(path)
    if (found) return found
    const parent = folder(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
    const created: LibraryTreeFolder = { kind: 'folder', path, name: path.slice(path.lastIndexOf('/') + 1), page: null, children: [] }
    parent.children.push(created)
    folders.set(path, created)
    return created
  }
  // Every ancestor prefix of any page path is a folder (O(N·depth) instead of O(N²))
  const folderPaths = new Set<string>()
  for (const page of pages) {
    for (const prefix of ancestors(page.path)) folderPaths.add(prefix)
  }
  for (const page of pages) {
    if (folderPaths.has(page.path)) folder(page.path).page = page
    else folder(page.path.includes('/') ? page.path.slice(0, page.path.lastIndexOf('/')) : '').children.push({ kind: 'page', page })
  }
  const order = (nodes: LibraryTreeNode[]): LibraryTreeNode[] => nodes
    .map(node => node.kind === 'folder' ? { ...node, children: order(node.children) } : node)
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'page' ? -1 : 1
      if (a.kind === 'folder' && b.kind === 'folder') return a.name.localeCompare(b.name)
      const [pa, pb] = [(a as LibraryTreePage).page, (b as LibraryTreePage).page]
      const [fa, fb] = [FIRST.has(pa.path.split('/').at(-1)!), FIRST.has(pb.path.split('/').at(-1)!)]
      return fa !== fb ? (fa ? -1 : 1) : pa.title.localeCompare(pb.title)
    })
  return order(root.children)
}

// The folders that hold a path, outermost first: a/b/c → a, a/b
export function ancestors(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'))
}
