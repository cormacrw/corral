import type { LibraryPageSummary } from '@corral/contracts'
import { describe, expect, it } from 'vitest'
import { pageFolders } from './library'

const page = (path: string): LibraryPageSummary => ({ path, title: path, summary: '', revision: 1, updatedAt: '', statuses: {} })

describe('pageFolders', () => {
  it('puts top-level pages first, then each folder in order, keeping the librarian\'s own order inside', () => {
    const folders = pageFolders(['overview', 'architecture/stable', 'apps/web', 'architecture/reins', 'glossary'].map(page))
    expect(folders.map(group => [group.folder, group.pages.map(p => p.path)])).toEqual([
      ['', ['overview', 'glossary']],
      ['apps', ['apps/web']],
      ['architecture', ['architecture/stable', 'architecture/reins']]
    ])
  })
})
