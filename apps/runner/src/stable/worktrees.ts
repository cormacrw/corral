import { readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { git } from './exec.ts'
import type { Repo } from './repos.ts'
import { exists } from './util.ts'

// Worktrees of a repository's bare clone (repos.ts), for every app's code on
// the runner: adding one at a ref or reusing the one there, telling a
// finished one from one cut off, and removing one. Each is called with the
// clone's lock held, except removeWorktree, which takes it.

// A checkout of a large repository under load can take minutes
export const CHECKOUT_TIMEOUT_MS = 10 * 60_000

// A read-only checkout at `ref`, reusing the worktree that's there. Returns an
// error message or null.
export async function checkoutOrAdd(bare: string, path: string, ref: string): Promise<string | null> {
  if (!(await keptWorktree(bare, path))) return addWorktree(bare, path, ['--detach', path, ref])
  const result = await git(['checkout', '--detach', '--force', ref], { cwd: path, timeoutMs: CHECKOUT_TIMEOUT_MS })
  return result.code === 0 ? null : result.stderr.trim() || 'git worktree add failed'
}

export async function addWorktree(bare: string, path: string, args: string[]): Promise<string | null> {
  const result = await git(['worktree', 'add', ...args], { cwd: bare, timeoutMs: CHECKOUT_TIMEOUT_MS })
  if (result.code === 0) return null
  // Half a checkout must not pass for a kept worktree next time
  await discardWorktree(bare, path)
  return result.stderr.trim() || 'git worktree add failed'
}

// Whether the folder is a worktree to reuse. One `git worktree add` never
// finished is discarded: the agent would miss files, and a WIP commit would
// record them as deleted.
export async function keptWorktree(bare: string, path: string): Promise<boolean> {
  if (!(await exists(path))) return false
  if (!(await unfinishedWorktree(path))) return true
  await discardWorktree(bare, path)
  return false
}

// `git worktree add` locks a worktree with this reason until it has finished
// checking out. Anything it can't vouch for counts as finished, so a working
// tree that might hold uncommitted changes is never removed by mistake: a
// timeout says nothing, and neither does a lock someone took on purpose.
async function unfinishedWorktree(path: string): Promise<boolean> {
  if (!(await exists(join(path, '.git')))) return true
  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: path })
  if (head.code === null) return false
  if (head.code !== 0) return true
  const lock = await git(['rev-parse', '--git-path', 'locked'], { cwd: path })
  if (lock.code !== 0) return false
  const reason = await readFile(resolve(path, lock.stdout.trim()), 'utf8').catch(() => null)
  return reason?.trim() === 'initializing'
}

// Called with the repo lock held. Two --force: the first ignores changes, the
// second the lock an unfinished `worktree add` left.
export async function discardWorktree(bare: string, path: string): Promise<void> {
  await git(['worktree', 'remove', '--force', '--force', path], { cwd: bare })
  await rm(path, { recursive: true, force: true })
  await git(['worktree', 'prune'], { cwd: bare })
}

export async function headSha(worktree: string, timeoutMs?: number): Promise<string | null> {
  const result = await git(['rev-parse', 'HEAD'], { cwd: worktree, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
  return result.code === 0 ? result.stdout.trim() : null
}

export async function hasUncommittedChanges(worktree: string, timeoutMs?: number): Promise<boolean> {
  const status = await git(['status', '--porcelain'], { cwd: worktree, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
  return status.code !== 0 || status.stdout.trim().length > 0
}

// Removes a worktree unless it holds uncommitted work (PRD §7.4). Returns
// whether it was removed.
export function removeWorktree(repo: Repo, path: string, force = false): Promise<boolean> {
  return repo.withLock(async () => {
    if (!(await exists(path))) {
      await repo.git(['worktree', 'prune'])
      return true
    }
    if (!force && await hasUncommittedChanges(path)) return false
    const result = await repo.git(['worktree', 'remove', '--force', '--force', path])
    if (result.code !== 0) await rm(path, { recursive: true, force: true })
    await repo.git(['worktree', 'prune'])
    return true
  })
}
