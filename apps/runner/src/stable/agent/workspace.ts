import type { AgentStart } from '@corral/stable-protocol/agent'
import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, stat, utimes } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { git } from '../exec.ts'
import { assertSafeRepository, openRepo, remoteRef, type RepoTimeouts } from '../repos.ts'
import { checkoutOrAdd, removeWorktree } from '../worktrees.ts'
import { errorText } from '../util.ts'

// Where an app's agent turns keep their files in the runner's data dir:
//
//   agents/<app>/work/<key>                     a scratch workspace
//   agents/<app>/checkouts/<owner>__<name>/<key>  a read-only checkout
//   agents/<app>/scratch/<key>                  the CLI adapter's own files (mcp.json)
//   agents/<app>/spool/<turnId>.jsonl           a turn's raw output
//
// The key is the turn's warm key when it has one, so a conversation's turns
// share their folders (a resumed Claude session is found by its working
// directory), and the turn's id otherwise. Factory's own folders are elsewhere
// (factory-runner layout.ts), so its sweep never sees these.

const CHECKOUT_TIMEOUTS: RepoTimeouts = { repoSync: 10 * 60_000, casPush: 2 * 60_000 }

export interface TurnPaths {
  // Kept after the turn: its warm key's, for the next turn
  kept: boolean
  // The agent's working directory, made by prepareWorkspace
  cwd: string
  scratchDir: string
  spool: string
}

// An app's ids as folder names. Anything that isn't plainly safe is hashed.
function folderName(id: string): string {
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32)
}

function appDir(dataDir: string, app: string): string {
  return join(dataDir, 'agents', folderName(app))
}

export function turnPaths(dataDir: string, app: string, start: AgentStart): TurnPaths {
  const root = appDir(dataDir, app)
  const key = start.warm ? `w-${folderName(start.warm.key)}` : `t-${folderName(start.turnId)}`
  const { workspace } = start
  return {
    kept: start.warm !== null,
    cwd: workspace.kind === 'checkout' ? join(root, 'checkouts', assertSafeRepository(workspace.repository).replace('/', '__'), key) : join(root, 'work', key),
    scratchDir: join(root, 'scratch', key),
    spool: join(root, 'spool', `${folderName(start.turnId)}.jsonl`)
  }
}

export function spoolDir(dataDir: string, app: string): string {
  return join(appDir(dataDir, app), 'spool')
}

// Makes the turn's folders. A checkout is fetched and put at the ref, a
// branch's latest commit when the ref names a branch; anything a previous
// turn changed in it is discarded. Returns an error message or null.
export async function prepareWorkspace(dataDir: string, start: AgentStart, paths: TurnPaths): Promise<string | null> {
  await mkdir(paths.scratchDir, { recursive: true })
  const { workspace } = start
  if (workspace.kind === 'scratch') {
    await mkdir(paths.cwd, { recursive: true })
    await stamp(paths)
    return null
  }
  const repo = openRepo(dataDir, workspace.repository, CHECKOUT_TIMEOUTS)
  const syncError = await repo.sync()
  if (syncError) return `Could not fetch ${workspace.repository}: ${syncError}`
  return repo.withLock(async () => {
    if (workspace.ref.startsWith('-')) return `Invalid git ref: ${workspace.ref}`
    await repo.git(['worktree', 'prune'])
    const ref = await repo.revParse(remoteRef(workspace.ref)) ? `origin/${workspace.ref}` : workspace.ref
    if (!(await repo.revParse(`${ref}^{commit}`))) return `${workspace.repository} has no branch, tag or commit ${workspace.ref}`
    await mkdir(join(paths.cwd, '..'), { recursive: true })
    const error = await checkoutOrAdd(repo.bare, paths.cwd, ref)
    if (error) return error
    // Untracked files a previous turn left; ignored ones (installed
    // dependencies) stay
    const clean = await git(['clean', '-fd'], { cwd: paths.cwd })
    if (clean.code !== 0) return clean.stderr.trim() || 'git clean failed'
    await stamp(paths)
    return null
  })
}

// A kept folder's last use, which the sweep goes by
async function stamp(paths: TurnPaths): Promise<void> {
  const now = new Date()
  await Promise.all([utimes(paths.cwd, now, now), utimes(paths.scratchDir, now, now)])
}

// A warm process lives minutes, but the folders of its key are kept for the
// conversation's next turn, which may never come. Folders nothing has used
// for this long go; a later turn makes them again, and its resumed session is
// still found by the same path.
export const IDLE_WORKSPACE_MS = 7 * 24 * 60 * 60_000

// Removes the app's turn folders that no live turn holds and that haven't
// been used for IDLE_WORKSPACE_MS, a checkout with its worktree. Also catches
// a one-shot turn's folders left by a runner that died before releasing them.
// The caller holds new turns back from their folders until it's done.
export async function sweepIdleWorkspaces(dataDir: string, app: string, inUse: (path: string) => boolean, now = Date.now()): Promise<void> {
  const root = appDir(dataDir, app)
  const idle = async (path: string) => {
    if (inUse(path)) return false
    const info = await stat(path).catch(() => null)
    return info !== null && now - info.mtimeMs > IDLE_WORKSPACE_MS
  }
  const children = async (dir: string) => (await readdir(dir).catch(() => [])).map(name => join(dir, name))
  for (const path of [...await children(join(root, 'work')), ...await children(join(root, 'scratch'))]) {
    if (await idle(path)) await rm(path, { recursive: true, force: true })
  }
  for (const repoDir of await children(join(root, 'checkouts'))) {
    // `owner__name`: an owner never has an underscore
    const repository = basename(repoDir).replace('__', '/')
    for (const path of await children(repoDir)) {
      if (!(await idle(path))) continue
      try {
        await removeWorktree(openRepo(dataDir, assertSafeRepository(repository), CHECKOUT_TIMEOUTS), path, true)
      } catch (error) {
        console.warn(`Could not remove the idle checkout ${path}: ${errorText(error)}`)
      }
      await rm(path, { recursive: true, force: true })
    }
  }
}

// A turn without a warm key leaves nothing behind
export async function releaseWorkspace(dataDir: string, start: AgentStart, paths: TurnPaths): Promise<void> {
  if (paths.kept) return
  try {
    if (start.workspace.kind === 'checkout') await removeWorktree(openRepo(dataDir, start.workspace.repository, CHECKOUT_TIMEOUTS), paths.cwd, true)
    await Promise.all([rm(paths.cwd, { recursive: true, force: true }), rm(paths.scratchDir, { recursive: true, force: true })])
  } catch (error) {
    console.warn(`Agent turn ${start.turnId}: could not remove its folders: ${errorText(error)}`)
  }
}
