import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { designRunnerMessageSchema, type DesignJob } from '@corral/contracts'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sweepWorktrees } from '../factory/sweep.ts'
import type { Capability } from '../stable/connection.ts'
import { exec, git } from '../stable/exec.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../stable/test-repo.ts'
import { exists } from '../stable/util.ts'
import { headSha } from '../stable/worktrees.ts'
import { startDesign } from './index.ts'

describe('Design catalog builds', () => {
  let dataDir: string
  let origin: string
  let commit: string
  let capability: Capability
  let design: ReturnType<typeof startDesign>
  const sent: unknown[] = []
  let connected: boolean
  let attempts: number

  function register(roles: string[]) {
    return startDesign({
      add(app) {
        capability = app
        return {
          connected, refreshUpdateStatus: async () => {},
          send(message) {
            attempts++
            if (connected) sent.push(message)
            return connected
          }
        }
      }
    }, { dataDir, roles })
  }

  beforeEach(async () => {
    dataDir = await createTestDataDir()
    origin = join(dirname(dataDir), 'origin')
    commit = (await headSha(origin))!
    connected = true
    attempts = 0
    design = register(['design'])
  })

  afterEach(async () => {
    await design?.shutdown()
    vi.unstubAllEnvs()
    await rm(dirname(dataDir), { recursive: true, force: true })
    sent.length = 0
  })

  function request(command: string, timeoutSeconds = 30) {
    const job: DesignJob = {
      kind: 'catalog_build', buildId: 'build', commit, repository: TEST_REPOSITORY, timeoutSeconds,
      declaration: { command, folder: 'out/site', declaredIn: 'CLAUDE.md', stories: 'src/*.stories.ts' }
    }
    capability.onMessage({ type: 'job.request', job })
  }

  async function result() {
    await expect.poll(() => sent.length).toBe(1)
    const message = designRunnerMessageSchema.parse(sent[0])
    if (message.type !== 'job.result' || message.result.kind !== 'catalog_build') throw new Error('Expected catalog result')
    expect(message.result.buildId).toBe('build')
    expect(capability.activeRuns()).toEqual([])
    expect(await readdir(join(dataDir, 'worktrees'))).toEqual([])
    return message.result.build
  }

  it('only registers on design runners and declines a mismatched contract', () => {
    expect(capability.app).toBe('design')
    expect(capability.toolContract).toBe(DESIGN_CONTRACT)
    const add = vi.fn()
    startDesign({ add }, { roles: ['developer'], dataDir })
    expect(add).not.toHaveBeenCalled()
    capability.onWelcome?.('incompatible')
    request('exit 1')
    expect(capability.activeRuns()).toEqual([])
  })

  async function commitFile(name: string, content: string) {
    await writeFile(join(origin, name), content)
    expect((await git(['add', name], { cwd: origin })).code).toBe(0)
    const update = await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'advance'], { cwd: origin })
    expect(update.code).toBe(0)
  }

  it('installs dependencies with a frozen lockfile before building a Node project', async () => {
    await commitFile('package.json', '{}')
    commit = (await headSha(origin))!
    await writeFile(join(dataDir, 'pnpm'), '#!/bin/sh\necho "$@"\nmkdir node_modules\n', { mode: 0o755 })
    vi.stubEnv('PATH', `${dataDir}:${process.env.PATH}`)
    request('test -d node_modules && mkdir -p out/site && touch out/site/index.html')
    expect(await result()).toMatchObject({ status: 'succeeded', log: expect.stringContaining('install --frozen-lockfile') })
  })

  it('stops before the declared command when installation fails', async () => {
    await commitFile('package.json', '{}')
    commit = (await headSha(origin))!
    await writeFile(join(dataDir, 'pnpm'), '#!/bin/sh\necho install-failure >&2\nexit 7\n', { mode: 0o755 })
    vi.stubEnv('PATH', `${dataDir}:${process.env.PATH}`)
    request('echo building; mkdir -p out/site; touch out/site/index.html')
    const build = await result()
    expect(build.status).toBe('failed')
    expect(build.log).toContain('install-failure')
    expect(build.log).not.toContain('building')
  })

  it('packs only the declared folder at the requested commit behind main', async () => {
    await commitFile('README.md', 'newer')
    request('mkdir -p out/site; git rev-parse HEAD > out/site/index.html; cp README.md out/site/story; echo built')
    const build = await result()
    if (build.status !== 'succeeded') throw new Error(build.error)
    expect(build.log).toContain('built')
    const archive = join(dataDir, 'bundle.tar')
    await writeFile(archive, Buffer.from(build.bundle.dataBase64, 'base64'))
    const unpacked = join(dataDir, 'unpacked')
    await mkdir(unpacked)
    expect((await exec('tar', ['-xf', archive, '-C', unpacked])).code).toBe(0)
    expect((await readdir(unpacked)).sort()).toEqual(['index.html', 'story'])
    expect((await readFile(join(unpacked, 'index.html'), 'utf8')).trim()).toBe(commit)
  })

  it.each([
    ['nonzero exit', 'touch out/site/index.html; exit 7'],
    ['missing folder', 'rmdir out/site'],
    ['missing root index', 'mkdir out/site/sub; touch out/site/sub/index.html'],
    ['nested symlink', 'touch out/site/index.html; mkdir out/site/sub; ln -s ../index.html out/site/sub/link'],
    ['oversize file', 'dd if=/dev/zero of=out/site/index.html bs=1 count=1 seek=30000000']
  ])('fails without uploading and retains the log tail on %s', async (scenario, command) => {
    request(`mkdir -p out/site; echo start; head -c 50000 /dev/zero | tr '\\000' x; echo marker >&2; ${command}`)
    const build = await result()
    expect(build.status).toBe('failed')
    expect(sent[0]).not.toHaveProperty('result.build.bundle')
    if (scenario !== 'nonzero exit' && build.status === 'failed') {
      expect(build.error).toContain('out/site')
      expect(build.error).not.toContain(dataDir)
    }
    expect(build.log).toContain('marker')
    expect(build.log).not.toContain('start')
  })

  it('times out the declared command', async () => {
    request('echo running; exec sleep 60', 1)
    expect(await result()).toMatchObject({ status: 'failed', log: expect.stringContaining('running') })
  })

  it('protects a live checkout during sweep, then stops the build and releases its slot', async () => {
    const root = join(dataDir, 'worktrees')
    const stale = join(root, `catalog-${randomUUID()}`)
    await mkdir(stale, { recursive: true })
    request('echo started; touch ../ready; exec sleep 60')
    await expect.poll(() => exists(join(root, 'ready'))).toBe(true)
    await rm(join(root, 'ready'))
    expect(capability.activeRuns()).toEqual([{ runId: 'build', leaseEpoch: 0 }])
    const sweep = await sweepWorktrees(dataDir, { keepTaskIds: [], keepPlanSessionIds: [] }, {
      pmTurnRunning: () => false, projectRunning: () => false, hasRun: () => false
    })
    expect(sweep.removed).toEqual([stale])
    expect(await readdir(root)).toHaveLength(1)
    await design?.shutdown()
    expect(await result()).toMatchObject({ status: 'failed', log: expect.stringContaining('started') })
  })

  it('retains the result across a lost connection', async () => {
    connected = false
    request('echo offline; exit 1')
    await expect.poll(() => attempts).toBe(1)
    expect(sent).toEqual([])
    expect(capability.activeRuns()).toHaveLength(1)
    connected = true
    capability.onWelcome?.(null)
    expect(await result()).toMatchObject({ status: 'failed' })
  })
})
