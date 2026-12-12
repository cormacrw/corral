import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RunnerMessage, RunJob } from '@corral/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentExit, AgentLauncher } from '../stable/agent-runtime.ts'
import { loadConfig, type RunnerConfig } from './config.ts'
import { exec, git } from '../stable/exec.ts'
import { runSetupJob } from './jobs.ts'
import { createRuntimes } from '../stable/runtimes.ts'
import { pruneTurboCaches, type LocalRuns } from './sweep.ts'
import type { ToolServer } from './mcp.ts'
import { barePath, pmWorktreePath, worktreePath } from './layout.ts'
import { RunManager } from './run-manager.ts'
import { createTestDataDir, pmJob, TEST_REPOSITORY, testConnection } from './test-repo.ts'
import { prepareWorkspace } from './workspace.ts'

const PROJECT = randomUUID()

// No PM turn running, every run still here and every project busy, unless a test says otherwise
function localRuns(overrides: Partial<LocalRuns> = {}): LocalRuns {
  return { pmTurnRunning: () => false, hasRun: () => true, projectRunning: () => true, ...overrides }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

describe('sweep_worktrees', () => {
  let dataDir: string
  let config: RunnerConfig

  beforeEach(async () => {
    dataDir = await createTestDataDir()
    config = { ...loadConfig({}), dataDir }
  })

  const setup = (runs: LocalRuns) => ({ config, runtimes: createRuntimes(config), runs })

  afterEach(async () => {
    await exec('chmod', ['-R', 'u+w', dirname(dataDir)])
    await rm(dirname(dataDir), { recursive: true, force: true })
  })

  function sweep(keepTaskIds: string[], keepPlanSessionIds: string[], pmTurnRunning?: (id: string) => boolean) {
    return runSetupJob(setup(localRuns(pmTurnRunning ? { pmTurnRunning } : {})), { kind: 'sweep_worktrees', keepTaskIds, keepPlanSessionIds })
  }

  async function prepare(job: Partial<RunJob>): Promise<void> {
    const prepared = await prepareWorkspace(dataDir, pmJob({ projectId: PROJECT, ...job }))
    expect(prepared.error).toBeNull()
  }

  async function developer(taskId: string): Promise<string> {
    await prepare({ role: 'developer', taskId, branch: `corral/${taskId}`, planSessionId: null })
    return worktreePath(dataDir, taskId, 'developer')
  }

  async function reviewer(taskId: string): Promise<string> {
    await prepare({ role: 'reviewer', taskId, planSessionId: null })
    return worktreePath(dataDir, taskId, 'reviewer')
  }

  async function pm(planSessionId: string): Promise<string> {
    await prepare({ planSessionId })
    return pmWorktreePath(dataDir, PROJECT, planSessionId)
  }

  it('lets the next PM turn recreate a swept worktree at the same path', async () => {
    const session = randomUUID()
    const path = await pm(session)
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [path], kept: [] })
    expect(await exists(path)).toBe(false)
    await pm(session)
    expect(await exists(join(path, '.git'))).toBe(true)
  })

  it('removes what is outside the keep lists, from disk and from the bare clone', async () => {
    const [a, b, s1, s2] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    const stay = [await developer(a), await reviewer(a), await pm(s1)]
    const go = [await developer(b), await reviewer(b), await pm(s2)]

    const result = await sweep([a], [s1])

    expect(result).toEqual({ kind: 'sweep_worktrees', removed: expect.arrayContaining(go), kept: [] })
    expect(result).toHaveProperty('removed.length', 3)
    for (const path of stay) expect(await exists(path)).toBe(true)
    for (const path of go) expect(await exists(path)).toBe(false)
    const list = await git(['worktree', 'list', '--porcelain'], { cwd: barePath(dataDir, TEST_REPOSITORY) })
    for (const path of stay) expect(list.stdout).toContain(path)
    for (const path of go) expect(list.stdout).not.toContain(path)
  })

  it('keeps a developer worktree with uncommitted changes and reports it', async () => {
    const path = await developer(randomUUID())
    await writeFile(join(path, 'work.txt'), 'not committed\n')
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [], kept: [path] })
    expect(await exists(join(path, 'work.txt'))).toBe(true)
  })

  it('force-removes review and pm worktrees with uncommitted changes', async () => {
    const paths = [await reviewer(randomUUID()), await pm(randomUUID())]
    for (const path of paths) await writeFile(join(path, 'scribble.txt'), 'x\n')
    const result = await sweep([], [])
    expect(result).toEqual({ kind: 'sweep_worktrees', removed: expect.arrayContaining(paths), kept: [] })
    for (const path of paths) expect(await exists(path)).toBe(false)
  })

  it('deletes an orphan folder with no repository, even inside a git checkout', async () => {
    // pnpm dev keeps the data dir inside a checkout, whose status is not the orphan's
    await git(['init', '--quiet'], { cwd: dirname(dataDir) })
    await writeFile(join(dirname(dataDir), 'dirty.txt'), 'x\n')
    const path = join(dataDir, 'worktrees', randomUUID())
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'left.txt'), 'x\n')
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [path], kept: [] })
    expect(await exists(path)).toBe(false)
  })

  it('deletes an orphan whose .git points at a clone that is gone', async () => {
    const path = join(dataDir, 'worktrees', `${randomUUID()}-review`)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, '.git'), `gitdir: ${join(dataDir, 'repos', 'gone.git', 'worktrees', 'x')}\n`)
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [path], kept: [] })
  })

  it('keeps an orphan repository with uncommitted changes and deletes a clean one', async () => {
    const dirty = join(dataDir, 'worktrees', randomUUID())
    const clean = join(dataDir, 'worktrees', randomUUID())
    for (const path of [dirty, clean]) {
      await mkdir(path, { recursive: true })
      await git(['init', '--quiet'], { cwd: path })
    }
    await writeFile(join(dirty, 'work.txt'), 'x\n')
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [clean], kept: [dirty] })
  })

  it('leaves names that match neither pattern alone', async () => {
    const root = join(dataDir, 'worktrees')
    const names = ['notes', 'pm-project-1-session-1', `${randomUUID()}-backup`, `pm-${randomUUID()}`]
    for (const name of names) await mkdir(join(root, name), { recursive: true })
    await writeFile(join(root, randomUUID()), 'a file, not a folder')
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [], kept: [] })
    expect(await readdir(root)).toHaveLength(names.length + 1)
  })

  it('does nothing when there are no worktrees yet', async () => {
    expect(await sweep([], [])).toEqual({ kind: 'sweep_worktrees', removed: [], kept: [] })
  })

  it('fails without removing anything when a bare clone cannot list its worktrees', async () => {
    const path = await developer(randomUUID())
    await mkdir(join(dataDir, 'repos', 'broken.git'))
    await expect(sweep([], [])).rejects.toThrow('broken.git')
    expect(await exists(path)).toBe(true)
  })

  it('never removes the pm worktree of a turn running on the runner', async () => {
    const sent: RunnerMessage[] = []
    const connection = testConnection((message: RunnerMessage) => sent.push(message) > 0)
    const tools = { register: () => () => {}, url: () => 'http://127.0.0.1:9/mcp' } as unknown as ToolServer
    let finish!: (exit: AgentExit) => void
    const runtime: AgentLauncher = {
      id: 'fake',
      spawn: (options) => {
        options.onLine('{}', { events: [], sessionId: 'fake-session', rateLimit: null, result: null })
        return { pid: -1, exited: new Promise(resolve => (finish = resolve)), kill: () => {} }
      }
    }
    const manager = new RunManager({ ...config, pmWarmSeconds: 0 }, connection, tools, new Map([['fake', runtime]]))
    const session = randomUUID()
    const path = pmWorktreePath(dataDir, PROJECT, session)
    manager.assign(pmJob({ runtime: 'fake', projectId: PROJECT, planSessionId: session }))
    await expect.poll(() => sent.some(m => m.type === 'run.started'), { timeout: 10_000 }).toBe(true)

    const pmTurnRunning = (id: string) => manager.pmTurnRunning(id)
    expect(await sweep([], [], pmTurnRunning)).toEqual({ kind: 'sweep_worktrees', removed: [], kept: [] })
    expect(await exists(path)).toBe(true)

    // Once the turn is over nothing protects it
    finish({ code: 0, signal: null })
    await expect.poll(() => sent.some(m => m.type === 'run.ended')).toBe(true)
    expect(await sweep([], [], pmTurnRunning)).toEqual({ kind: 'sweep_worktrees', removed: [path], kept: [] })
  })

  describe('delivery checkouts', () => {
    const job = (keepParentIds?: string[]) => runSetupJob(setup(localRuns()), { kind: 'sweep_worktrees', keepTaskIds: [], keepPlanSessionIds: [], ...(keepParentIds ? { keepParentIds } : {}) })
    const parentId = randomUUID()
    async function deliveryWorktree() {
      const prepared = await prepareWorkspace(dataDir, pmJob({ runId: 'e1', role: 'reviewer', planSessionId: null, taskId: null, taskRef: null, parentId, branch: 'main', headSha: 'origin/main' }))
      expect(prepared.error).toBeNull()
      return prepared.workspace!.path
    }

    it('removes one whose delivery is off the list', async () => {
      const path = await deliveryWorktree()
      expect(await job([])).toEqual({ kind: 'sweep_worktrees', removed: [path], kept: [] })
      expect(await exists(path)).toBe(false)
    })

    it('keeps one on the list', async () => {
      const path = await deliveryWorktree()
      await job([parentId])
      expect(await exists(path)).toBe(true)
    })

    it('leaves them alone for a server that sends no list', async () => {
      const path = await deliveryWorktree()
      await job()
      expect(await exists(path)).toBe(true)
    })

    it('keeps a developer checkout with uncommitted changes', async () => {
      const prepared = await prepareWorkspace(dataDir, pmJob({ runId: 'e2', role: 'developer', planSessionId: null, taskId: null, taskRef: null, parentId, branch: `corral/delivery-${parentId}`, headSha: null }))
      expect(prepared.error).toBeNull()
      const path = prepared.workspace!.path
      await writeFile(join(path, 'work.txt'), 'not committed\n')
      expect(await job([])).toEqual({ kind: 'sweep_worktrees', removed: [], kept: [path] })
      expect(await exists(join(path, 'work.txt'))).toBe(true)
    })
  })

  describe('scratch and spool files', () => {
    const scratch = (name: string) => join(dataDir, 'scratch', name)
    const spool = (runId: string) => join(dataDir, 'spool', `${runId}.jsonl`)
    async function readOnlyScratch(name: string) {
      const dir = join(scratch(name), 'designs')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'design.md'), '# Design')
      await chmod(dir, 0o555)
      return scratch(name)
    }
    const sweepFiles = (keepPlanSessionIds: string[], pmTurnRunning: (id: string) => boolean = () => false, runIsHere?: (id: string) => boolean) =>
      runSetupJob(setup(localRuns({ pmTurnRunning, ...(runIsHere ? { hasRun: runIsHere } : {}) })), { kind: 'sweep_worktrees', keepTaskIds: [], keepPlanSessionIds })

    it('removes the PM scratch of a session off the keep list, and keeps the rest', async () => {
      const [kept, active, gone] = [randomUUID(), randomUUID(), randomUUID()]
      const paths = [kept, active, gone].map(session => readOnlyScratch(`pm-${PROJECT}-${session}`))
      const [keptPath, activePath, gonePath] = await Promise.all(paths)

      expect(await sweepFiles([kept], id => id === active)).toEqual({ kind: 'sweep_worktrees', removed: [], kept: [] })

      expect(await exists(keptPath!)).toBe(true)
      expect(await exists(activePath!)).toBe(true)
      expect(await exists(gonePath!)).toBe(false)
    })

    it('removes run files a dead runner left, but never those of a run still here', async () => {
      const [dead, live] = [randomUUID(), randomUUID()]
      await Promise.all([readOnlyScratch(dead), readOnlyScratch(live)])
      await mkdir(join(dataDir, 'spool'), { recursive: true })
      await Promise.all([writeFile(spool(dead), '{}\n'), writeFile(spool(live), '{}\n')])

      await sweepFiles([], () => false, id => id === live)

      expect(await exists(scratch(dead))).toBe(false)
      expect(await exists(spool(dead))).toBe(false)
      expect(await exists(scratch(live))).toBe(true)
      expect(await exists(spool(live))).toBe(true)
    })

    it('touches no run files when it cannot tell which are live, nor anything not named like one', async () => {
      const run = randomUUID()
      await Promise.all([readOnlyScratch(run), readOnlyScratch('notes')])

      await sweepFiles([])
      expect(await exists(scratch(run))).toBe(true)
      await sweepFiles([], () => false, () => false)
      expect(await exists(scratch(run))).toBe(false)
      expect(await exists(scratch('notes'))).toBe(true)
    })
  })

  describe('Turbo caches', () => {
    const DAY = 24 * 60 * 60_000
    const cache = (project: string) => join(dataDir, 'turbo-cache', project)

    // A Turbo entry: an archive, its meta and manifest files, last used daysAgo
    async function entry(project: string, hash: string, daysAgo: number, bytes = 10): Promise<void> {
      await mkdir(cache(project), { recursive: true })
      const when = new Date(Date.now() - daysAgo * DAY)
      for (const [name, size] of [[`${hash}.tar.zst`, bytes], [`${hash}-meta.json`, 2], [`${hash}-manifest.json`, 2]] as const) {
        await writeFile(join(cache(project), name), 'x'.repeat(size))
        await utimes(join(cache(project), name), when, when)
      }
    }

    async function hashes(project: string): Promise<string[]> {
      return [...new Set((await readdir(cache(project))).map(name => name.split(/[-.]/)[0]!))].sort()
    }

    it('deletes entries unused for longer than the age limit, all of their files together', async () => {
      await Promise.all([entry('p1', 'old', 8), entry('p1', 'recent', 6)])
      await pruneTurboCaches(dataDir, () => false)
      expect(await hashes('p1')).toEqual(['recent'])
      expect((await readdir(cache('p1'))).sort()).toEqual(['recent-manifest.json', 'recent-meta.json', 'recent.tar.zst'])
    })

    it('deletes the oldest entries until the project is under the size cap', async () => {
      await Promise.all([entry('p1', 'a', 3, 100), entry('p1', 'b', 2, 100), entry('p1', 'c', 1, 100), entry('p2', 'z', 3, 100)])
      await pruneTurboCaches(dataDir, () => false, Date.now(), { maxAgeMs: 7 * DAY, maxBytes: 250 })
      expect(await hashes('p1')).toEqual(['b', 'c'])
      expect(await hashes('p2')).toEqual(['z'])
    })

    it('leaves the cache of a project with an active run alone, through the sweep job', async () => {
      await Promise.all([entry('busy', 'old', 30), entry('idle', 'old', 30)])
      await runSetupJob(setup(localRuns({ hasRun: () => false, projectRunning: project => project === 'busy' })), { kind: 'sweep_worktrees', keepTaskIds: [], keepPlanSessionIds: [] })
      expect(await hashes('busy')).toEqual(['old'])
      expect(await exists(cache('idle'))).toBe(true)
      expect(await hashes('idle')).toEqual([])
    })

    it('prunes nothing when the sweep cannot tell which projects are running', async () => {
      await entry('p1', 'old', 30)
      await sweep([], [])
      expect(await hashes('p1')).toEqual(['old'])
    })
  })
})
