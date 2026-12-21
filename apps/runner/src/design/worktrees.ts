import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isUuid } from '@corral/core'
import type { Repo } from '../stable/repos.ts'
import { addWorktree, removeWorktree } from '../stable/worktrees.ts'

// A catalog checkout belongs to one invocation, even when a build is retried.
// Only a runner crash can leave one for the hourly sweep.
const activeCatalogs = new Set<string>()

export function staleCatalog(name: string): boolean {
  return name.startsWith('catalog-') && isUuid(name.slice('catalog-'.length)) && !activeCatalogs.has(name)
}

export async function withCatalogWorktree<T>(repo: Repo, dataDir: string, commit: string, use: (path: string) => Promise<T>): Promise<T> {
  const name = `catalog-${randomUUID()}`
  const path = join(dataDir, 'worktrees', name)
  activeCatalogs.add(name)
  try {
    const error = await repo.withLock(() => addWorktree(repo.bare, path, ['--detach', path, commit]))
    if (error) throw new Error(error)
    try {
      return await use(path)
    } finally {
      await removeWorktree(repo, path, true)
    }
  } finally {
    activeCatalogs.delete(name)
  }
}
