import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { designRunnerMessageSchema, type DesignJob, type DesignRunnerMessage } from '@corral/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Capability } from '../stable/connection.ts'
import { exec, git } from '../stable/exec.ts'
import { barePath } from '../stable/repos.ts'
import { createRuntimes } from '../stable/runtimes.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../stable/test-repo.ts'
import { exists } from '../stable/util.ts'
import { headSha } from '../stable/worktrees.ts'
import { startDesign } from './index.ts'
import { sessionWorktree } from './sessions.ts'

// Stands in for `claude`. Each prompt writes <prompt>.txt and commits it,
// except "hang", which says it's working and never finishes, "wait", which finishes once a release file appears, and "dirty", which leaves its file
// uncommitted. A --resume of any session but "cli-session" fails at startup.
const FAKE_CLAUDE = `#!/usr/bin/env node
const { appendFileSync, existsSync, rmSync, writeFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { createInterface } = require('node:readline')
const args = process.argv.slice(2)
appendFileSync(__filename + '.log', JSON.stringify({ args, cwd: process.cwd(), pid: process.pid }) + '\\n')
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
if (resume && resume !== 'cli-session') {
  console.error('No conversation found with session ID: ' + resume)
  process.exit(1)
}
function answer(content, released = false) {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cli-session' }))
  if (content === 'hang') {
    console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working' }] } }))
    return
  }
  if (content === 'wait' && !released) {
    console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Waiting' }] } }))
    const timer = setInterval(() => {
      if (!existsSync('release')) return
      clearInterval(timer)
      rmSync('release')
      answer(content, true)
    }, 20)
    return
  }
  writeFileSync(content + '.txt', content)
  if (content !== 'dirty') {
    execFileSync('git', ['add', '-A'])
    execFileSync('git', ['commit', '-q', '-m', content])
  }
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Did ' + content }] } }))
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done', session_id: 'cli-session' }))
}
if (args.includes('-p')) {
  answer(args[args.indexOf('-p') + 1])
} else {
  createInterface({ input: process.stdin })
    .on('line', line => answer(JSON.parse(line).message.content))
    .on('close', () => process.exit(0))
}
`

interface Call { args: string[], cwd: string, pid: number }

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const BUILD = 'mkdir -p out && echo "<html></html>" > out/index.html && echo built'

describe('Design session turns', () => {
  let root: string
  let dataDir: string
  let origin: string
  let claudeBin: string
  let main: string
  const runners: Runner[] = []

  interface Runner {
    dataDir: string
    capability: Capability
    sent: DesignRunnerMessage[]
    // null holds the answer back
    allowPush: boolean | null
    design: ReturnType<typeof startDesign>
  }

  function runner(dir: string): Runner {
    const runtimes = createRuntimes({ claudeBin, claudeConfigDir: join(root, '.claude'), codexBin: '/nonexistent/codex', codexHome: '/nonexistent/.codex', antigravityBin: '/nonexistent/agy', antigravityHome: '/nonexistent/.gemini' })
    const self = { dataDir: dir, sent: [], allowPush: true } as unknown as Runner
    self.design = startDesign({
      add(app) {
        self.capability = app
        return {
          connected: true, refreshUpdateStatus: async () => {},
          send(raw) {
            const message = designRunnerMessageSchema.parse(raw)
            self.sent.push(message)
            if (message.type === 'push.request' && self.allowPush !== null) {
              const { sessionId, turnId, epoch, commit } = message
              queueMicrotask(() => self.capability.onMessage({ type: 'push.permission', sessionId, turnId, epoch, commit, allowed: self.allowPush }))
            }
            return true
          }
        }
      }
    }, { dataDir: dir, roles: ['design'], gitAuthor: { name: 'Corral', email: 'corral@example.com' } }, runtimes)
    runners.push(self)
    return self
  }

  beforeEach(async () => {
    // An agent's own environment points pushes nowhere
    vi.stubEnv('GIT_CONFIG_COUNT', '0')
    dataDir = await createTestDataDir()
    root = dirname(dataDir)
    origin = join(root, 'origin')
    main = (await headSha(origin))!
    claudeBin = join(root, 'claude')
    await writeFile(claudeBin, FAKE_CLAUDE)
    await chmod(claudeBin, 0o755)
  })

  afterEach(async () => {
    await Promise.all(runners.splice(0).map(r => r.design?.shutdown()))
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  function turn(r: Runner, overrides: Partial<Extract<DesignJob, { kind: 'session_turn' }>> & { turnId: string, prompt: string }) {
    const job: DesignJob = {
      kind: 'session_turn', sessionId: 's1', epoch: 1, branch: 'design/session-s1',
      repository: TEST_REPOSITORY, commit: main, timeoutSeconds: 60,
      declaration: { command: BUILD, folder: 'out', declaredIn: 'CLAUDE.md', stories: '*.stories.ts' },
      runtime: 'claude-code', model: null, systemPrompt: 'Design instructions', resumeSessionId: null, fallbackPrompt: null, idleSeconds: 0,
      ...overrides
    }
    r.capability.onMessage({ type: 'job.request', job })
  }

  async function result(r: Runner, turnId: string) {
    let found: Extract<DesignRunnerMessage, { type: 'job.result' }>['result'] | undefined
    await expect.poll(() => {
      const message = r.sent.find(m => m.type === 'job.result' && m.result.kind === 'session_turn' && m.result.turnId === turnId)
      found = message?.type === 'job.result' ? message.result : undefined
      return found !== undefined
    }, { timeout: 20_000 }).toBe(true)
    if (found?.kind !== 'session_turn') throw new Error('Expected a session turn result')
    return found
  }

  async function calls(): Promise<Call[]> {
    const log = await readFile(`${claudeBin}.log`, 'utf8').catch(() => '')
    return log.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Call)
  }

  async function originBranch(): Promise<string | null> {
    const result = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/design/session-s1'], { cwd: origin })
    return result.code === 0 ? result.stdout.trim() : null
  }

  async function filesAt(ref: string): Promise<string[]> {
    const result = await git(['ls-tree', '--name-only', ref], { cwd: origin })
    return result.stdout.trim().split('\n').sort()
  }

  it('runs the first turn in a worktree off the default branch, rebuilds, pushes and uploads', async () => {
    const r = runner(dataDir)
    turn(r, { turnId: 't1', prompt: 'button' })
    const first = await result(r, 't1')
    const cwd = sessionWorktree(dataDir, 's1')

    expect((await calls())[0]!.cwd).toBe(cwd)
    expect(first.outcome.kind).toBe('completed')
    expect(first.agentSessionId).toBe('cli-session')
    expect(first.build).toMatchObject({ status: 'succeeded' })
    expect(first.commit).toBe(await originBranch())
    expect(await filesAt(first.commit!)).toEqual(['README.md', 'button.txt'])
    // The build output stays out of the session's work
    expect(await exists(join(cwd, 'out'))).toBe(false)
    expect((await git(['branch', '--show-current'], { cwd })).stdout.trim()).toBe('design/session-s1')
    const types = r.sent.map(m => m.type)
    expect(types.indexOf('turn.rebuilding')).toBeLessThan(types.indexOf('push.request'))
    expect(types.indexOf('push.request')).toBeLessThan(types.indexOf('job.result'))
    expect(r.sent).toContainEqual({ type: 'session.worktrees', sessionIds: ['s1'] })
    expect(r.capability.activeRuns()).toEqual([])
  })

  it('resumes the CLI session in the same worktree, committing leftovers under the runner author', async () => {
    const r = runner(dataDir)
    turn(r, { turnId: 't1', prompt: 'button' })
    const first = await result(r, 't1')
    turn(r, { turnId: 't2', epoch: 2, prompt: 'dirty', resumeSessionId: first.agentSessionId })
    const second = await result(r, 't2')

    const [one, two] = await calls()
    expect(two!.cwd).toBe(one!.cwd)
    expect(two!.args).toContain('--resume')
    expect(two!.args[two!.args.indexOf('--resume') + 1]).toBe('cli-session')
    expect(second.commit).toBe(await originBranch())
    expect(await filesAt(second.commit!)).toEqual(['README.md', 'button.txt', 'dirty.txt'])
    expect((await git(['log', '-1', '--format=%an', second.commit!], { cwd: origin })).stdout.trim()).toBe('Corral')
  })

  it('cold-starts on another runner from the pushed branch', async () => {
    const r = runner(dataDir)
    turn(r, { turnId: 't1', prompt: 'button' })
    const first = await result(r, 't1')
    await r.design!.shutdown()

    const other = join(root, 'other')
    await mkdir(join(other, 'repos'), { recursive: true })
    const bare = barePath(other, TEST_REPOSITORY)
    await exec('git', ['clone', '--quiet', '--bare', origin, bare])
    await exec('git', ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], { cwd: bare })
    const r2 = runner(other)
    turn(r2, { turnId: 't2', epoch: 2, prompt: 'card', resumeSessionId: 'lost-session', fallbackPrompt: 'card' })
    const second = await result(r2, 't2')

    expect(second.outcome.kind).toBe('completed')
    expect(await filesAt(second.commit!)).toEqual(['README.md', 'button.txt', 'card.txt'])
    expect((await git(['rev-parse', `${second.commit!}~1`], { cwd: origin })).stdout.trim()).toBe(first.commit)
    expect(second.commit).toBe(await originBranch())
  })

  it('reports a failed build with its log and still pushes the turn', async () => {
    const r = runner(dataDir)
    turn(r, { turnId: 't1', prompt: 'button', declaration: { command: 'echo boom; exit 3', folder: 'out', declaredIn: 'CLAUDE.md', stories: '*' } })
    const first = await result(r, 't1')

    expect(first.build?.status).toBe('failed')
    expect(first.build?.log).toContain('boom')
    expect(await originBranch()).toBe(first.commit)
    expect(await filesAt(first.commit!)).toContain('button.txt')
  })

  it('reports stuck without a catalog declaration', async () => {
    const r = runner(dataDir)
    turn(r, { turnId: 't1', prompt: 'button', declaration: null })
    const first = await result(r, 't1')
    expect(first.outcome.kind).toBe('stuck')
    expect(first.build).toBeNull()
    expect(r.sent.some(m => m.type === 'turn.rebuilding')).toBe(false)
  })

  it('neither pushes nor uploads once the lease epoch moved', async () => {
    const r = runner(dataDir)
    r.allowPush = false
    turn(r, { turnId: 't1', prompt: 'button' })
    await expect.poll(() => r.sent.some(m => m.type === 'push.request'), { timeout: 20_000 }).toBe(true)
    await expect.poll(() => r.capability.activeRuns()).toEqual([])

    expect(await originBranch()).toBeNull()
    expect(r.sent.some(m => m.type === 'job.result')).toBe(false)
  })

  it('stops a running turn and pushes nothing', async () => {
    const r = runner(dataDir)
    turn(r, { turnId: 't1', prompt: 'hang', idleSeconds: 60 })
    await expect.poll(async () => (await calls()).length, { timeout: 20_000 }).toBe(1)
    await expect.poll(() => r.sent.some(m => m.type === 'turn.events')).toBe(true)
    const [{ pid }] = await calls() as [Call]
    r.capability.onMessage({ type: 'turn.stop', sessionId: 's1', turnId: 't1', epoch: 1, reason: 'Stopped by the human' })
    const first = await result(r, 't1')

    expect(first.outcome.kind).toBe('stopped')
    expect(first.exit.kind).toBe('stopped')
    await expect.poll(() => running(pid)).toBe(false)
    expect(await originBranch()).toBeNull()
  })

  it('reports a turn stopped while it waits for push permission, pushing nothing', async () => {
    const r = runner(dataDir)
    r.allowPush = null
    turn(r, { turnId: 't1', prompt: 'button' })
    await expect.poll(() => r.sent.some(m => m.type === 'push.request'), { timeout: 20_000 }).toBe(true)
    r.capability.onMessage({ type: 'turn.stop', sessionId: 's1', turnId: 't1', epoch: 1, reason: 'Stopped by the human' })
    const first = await result(r, 't1')

    expect(first.outcome.kind).toBe('stopped')
    expect(first.build).toBeNull()
    expect(r.sent.filter(m => m.type === 'job.result')).toHaveLength(1)
    expect(await originBranch()).toBeNull()
  })

  describe('warm process', () => {
    async function warmTurn(r: Runner, idleSeconds: number) {
      turn(r, { turnId: 't1', prompt: 'button', idleSeconds })
      await result(r, 't1')
      const [call] = await calls()
      return call!.pid
    }

    it('takes the next turn and holds no slot while idle', async () => {
      const r = runner(dataDir)
      const pid = await warmTurn(r, 60)
      expect(running(pid)).toBe(true)
      expect(r.capability.activeRuns()).toEqual([])

      turn(r, { turnId: 't2', epoch: 2, prompt: 'card', resumeSessionId: 'cli-session', idleSeconds: 60 })
      const second = await result(r, 't2')
      expect(await calls()).toHaveLength(1)
      expect(await filesAt(second.commit!)).toEqual(['README.md', 'button.txt', 'card.txt'])
    })

    it('survives a stale Stop for an earlier turn while it answers a later one', async () => {
      const r = runner(dataDir)
      const pid = await warmTurn(r, 60)
      turn(r, { turnId: 't2', epoch: 2, prompt: 'wait', resumeSessionId: 'cli-session', idleSeconds: 60 })
      await expect.poll(() => r.sent.some(m => m.type === 'turn.events' && m.turnId === 't2')).toBe(true)
      r.capability.onMessage({ type: 'turn.stop', sessionId: 's1', turnId: 't1', epoch: 1, reason: 'Late stop' })
      await writeFile(join(sessionWorktree(dataDir, 's1'), 'release'), '')
      const second = await result(r, 't2')

      expect(second.outcome.kind).toBe('completed')
      expect(await filesAt(second.commit!)).toContain('wait.txt')
      expect(second.commit).toBe(await originBranch())
      expect(running(pid)).toBe(true)
    })

    it('dies on Stop', async () => {
      const r = runner(dataDir)
      const pid = await warmTurn(r, 60)
      r.capability.onMessage({ type: 'turn.stop', sessionId: 's1', turnId: 't1', epoch: 1, reason: 'Stop' })
      await expect.poll(() => running(pid)).toBe(false)
    })

    it('dies at the warm timeout', async () => {
      const r = runner(dataDir)
      const pid = await warmTurn(r, 1)
      await expect.poll(() => running(pid), { timeout: 10_000 }).toBe(false)
    })

    it('dies on runner shutdown', async () => {
      const r = runner(dataDir)
      const pid = await warmTurn(r, 60)
      await r.design!.shutdown()
      expect(running(pid)).toBe(false)
    })
  })
})
