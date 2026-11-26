import type { LibraryPageSummary } from '@corral/contracts'
import { describe, expect, it } from 'vitest'
import { ancestors, folderLabel, pageFolders, pageTree, type LibraryTreeNode } from './library'

const page = (path: string): LibraryPageSummary => ({ project: 'corral', path, title: path, summary: '', revision: 1, updatedAt: '', statuses: {} })

describe('pageFolders', () => {
  it('puts top-level pages first, then each folder in order, keeping the librarian\'s own order inside', () => {
    const folders = pageFolders(['overview', 'architecture/stable', 'apps/web-ui', 'architecture/reins', 'glossary'].map(page))
    expect(folders.map(group => [group.folder, group.pages.map(p => p.path)])).toEqual([
      ['', ['overview', 'glossary']],
      ['apps', ['apps/web-ui']],
      ['architecture', ['architecture/stable', 'architecture/reins']]
    ])
  })

  it('names folders as headings', () => {
    expect(['', 'ui', 'dev', 'architecture', 'dev-tools'].map(folderLabel)).toEqual(['Start here', 'UI', 'Dev', 'Architecture', 'Dev tools'])
  })

  it('builds a tree of folders, any depth, with a folder\'s own page and overviews first', () => {
    const tree = pageTree(['overview', 'glossary', 'architecture', 'architecture/stable', 'architecture/runner/worktrees', 'architecture/runner/clis', 'apps/web-ui'].map(page))
    const shape = (nodes: LibraryTreeNode[]): unknown[] => nodes.map(node => node.kind === 'page' ? node.page.path : { [node.path]: [node.page?.path ?? null, ...shape(node.children)] })
    expect(shape(tree)).toEqual([
      'overview',
      'glossary',
      { apps: [null, 'apps/web-ui'] },
      { architecture: ['architecture', 'architecture/stable', { 'architecture/runner': [null, 'architecture/runner/clis', 'architecture/runner/worktrees'] }] }
    ])
    expect(ancestors('architecture/runner/clis')).toEqual(['architecture', 'architecture/runner'])
  })
})
