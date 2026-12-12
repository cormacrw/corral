import { rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { exec } from '../stable/exec.ts'
import { inspectIntegration, prepareIntegration, pushIntegration } from './integration.ts'
import { createTestDataDir, TEST_REPOSITORY as repository } from './test-repo.ts'

let dataDir: string
let origin: string

async function run(...args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...args], { cwd: origin })
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

// Commits one file on a new branch from `from`; origin stays on main
async function commit(branch: string, from: string, file: string, text: string): Promise<string> {
  await run('checkout', '--quiet', '-b', branch, from)
  await writeFile(join(origin, file), text)
  await run('add', '.')
  await run('commit', '--quiet', '-m', `Change ${file}`)
  const sha = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  return sha
}

const job = (submissionId: string, headSha: string, baseSha: string, expectedTargetSha: string) => ({
  kind: 'integration_prepare' as const, repository, targetBranch: 'delivery', expectedTargetSha, submissionId, headSha, baseSha,
  message: `TA-1: Change\n\nCorral-Submission: ${submissionId}\n`, committedAt: '2026-10-30T12:00:00.000Z', candidateRef: null
})

async function integrate(submissionId: string, headSha: string, baseSha: string, expected: string): Promise<string> {
  const prepared = await prepareIntegration(dataDir, null, job(submissionId, headSha, baseSha, expected))
  expect(prepared.status).toBe('prepared')
  expect(await pushIntegration(dataDir, { kind: 'integration_push', repository, targetBranch: 'delivery', expectedTargetSha: expected, candidateSha: prepared.commitSha! })).toMatchObject({ pushed: true })
  return prepared.commitSha!
}

let tip: string
beforeEach(async () => {
  // An agent running these tests has a push URL that always fails
  vi.stubEnv('GIT_CONFIG_COUNT', '0')
  dataDir = await createTestDataDir()
  origin = join(dirname(dataDir), 'origin')
  await run('branch', 'delivery', 'main')
  tip = await run('rev-parse', 'main')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dirname(dataDir), { recursive: true, force: true })
})

it('puts a task on the delivery branch as one commit with its author, leaving the task branch as reviewed', async () => {
  await commit('task-a', 'delivery', 'a.txt', 'a\n')
  await run('checkout', '--quiet', 'task-a')
  await writeFile(join(origin, 'a2.txt'), 'more\n')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Second commit')
  await run('checkout', '--quiet', 'main')
  const head = await run('rev-parse', 'task-a')
  const sha = await integrate('sub-a', head, tip, tip)
  expect(await run('rev-parse', 'delivery')).toBe(sha)
  expect(await run('rev-list', '--count', `${tip}..delivery`)).toBe('1')
  expect(await run('rev-parse', `${sha}^`)).toBe(tip)
  expect(await run('log', '-1', '--format=%an', 'delivery')).toBe(await run('log', '-1', '--format=%an', 'task-a'))
  expect(await run('log', '-1', '--format=%B', 'delivery')).toBe('TA-1: Change\n\nCorral-Submission: sub-a')
  expect(await run('ls-tree', '--name-only', 'delivery')).toBe('README.md\na.txt\na2.txt')
  expect(await run('rev-parse', 'task-a')).toBe(head)
})

it('applies only the task\'s own change on top of a delivery that moved', async () => {
  const a = await commit('task-a', 'delivery', 'a.txt', 'a\n')
  const b = await commit('task-b', 'delivery', 'b.txt', 'b\n')
  const first = await integrate('sub-a', a, tip, tip)
  expect(await prepareIntegration(dataDir, null, job('sub-b', b, tip, tip))).toMatchObject({ status: 'moved', targetSha: first })
  const second = await integrate('sub-b', b, tip, first)
  expect(await run('rev-parse', `${second}^`)).toBe(first)
  expect(await run('ls-tree', '--name-only', 'delivery')).toBe('README.md\na.txt\nb.txt')
})

it('reports a conflict without touching the delivery branch', async () => {
  const a = await commit('task-a', 'delivery', 'same.txt', 'a\n')
  const b = await commit('task-b', 'delivery', 'same.txt', 'b\n')
  const first = await integrate('sub-a', a, tip, tip)
  expect(await prepareIntegration(dataDir, null, job('sub-b', b, tip, first))).toMatchObject({ status: 'conflict', files: ['same.txt'], commitSha: null })
  expect(await run('rev-parse', 'delivery')).toBe(first)
})

it('finds a submission already on the remote, so a retry adds no second commit', async () => {
  const a = await commit('task-a', 'delivery', 'a.txt', 'a\n')
  const sha = await integrate('sub-a', a, tip, tip)
  expect(await inspectIntegration(dataDir, { kind: 'integration_inspect', repository, targetBranch: 'delivery', submissionId: 'sub-a' })).toEqual({ kind: 'integration_inspect', targetSha: sha, integratedSha: sha })
  expect(await prepareIntegration(dataDir, null, job('sub-a', a, tip, sha))).toMatchObject({ status: 'integrated', commitSha: sha })
  expect(await inspectIntegration(dataDir, { kind: 'integration_inspect', repository, targetBranch: 'delivery', submissionId: 'sub-other' })).toMatchObject({ integratedSha: null })
  expect(await run('rev-list', '--count', `${tip}..delivery`)).toBe('1')
})

// The steps a delivery rebase task's prompt gives the developer (COR-387)
it('still finds every submission after the delivery branch is squashed and rebased through a conflict', async () => {
  const a = await commit('task-a', 'delivery', 'same.txt', 'a\n')
  const b = await commit('task-b', 'delivery', 'b.txt', 'b\n')
  const first = await integrate('sub-a', a, tip, tip)
  const second = await integrate('sub-b', b, tip, first)
  await commit('moved', 'main', 'same.txt', 'target\n')
  await run('merge', '--quiet', '--ff-only', 'moved')

  await run('checkout', '--quiet', 'delivery')
  const script = 'base=$(git merge-base HEAD main) && git reset --soft "$base" && git log --format=%B "$base..ORIG_HEAD" | git -c user.name=Dev -c user.email=dev@example.com commit -F -'
  const squashed = await exec('sh', ['-c', script], { cwd: origin })
  expect(squashed.stderr).toBe('')
  expect(await run('rev-list', '--count', 'main..HEAD')).toBe('1')
  expect((await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'rebase', 'main'], { cwd: origin })).code).toBe(1)
  await writeFile(join(origin, 'same.txt'), 'target\na\n')
  await run('add', '.')
  const resolved = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'rebase', '--continue'], { cwd: origin, env: { ...process.env, GIT_EDITOR: 'true' } })
  expect(resolved.code).toBe(0)
  expect(await run('rev-list', '--count', 'main..HEAD')).toBe('1')
  const head = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')

  for (const [id, headSha] of [['sub-a', a], ['sub-b', b]] as const) {
    expect(await prepareIntegration(dataDir, null, job(id, headSha, tip, second))).toMatchObject({ status: 'integrated', commitSha: head, targetSha: head })
  }
  expect(await run('rev-parse', 'delivery')).toBe(head)
})

it('refuses a stale runner\'s push even when its own clone still shows the old head', async () => {
  const a = await commit('task-a', 'delivery', 'a.txt', 'a\n')
  const stale = await prepareIntegration(dataDir, null, job('sub-a', a, tip, tip))
  // Newer work lands from elsewhere; this clone hasn't fetched it
  await run('update-ref', 'refs/heads/delivery', await commit('newer', 'delivery', 'newer.txt', 'n\n'))
  const newer = await run('rev-parse', 'delivery')
  const push = await pushIntegration(dataDir, { kind: 'integration_push', repository, targetBranch: 'delivery', expectedTargetSha: tip, candidateSha: stale.commitSha! })
  expect(push.pushed).toBe(false)
  expect(push.error).toContain('stale info')
  expect(await run('rev-parse', 'delivery')).toBe(newer)
  expect(await pushIntegration(dataDir, { kind: 'integration_push', repository, targetBranch: 'delivery', expectedTargetSha: newer, candidateSha: stale.commitSha! })).toMatchObject({ pushed: false, error: expect.stringContaining('isn\'t built on') })
})

it('publishes a candidate for CI without moving the delivery branch', async () => {
  const a = await commit('task-a', 'delivery', 'a.txt', 'a\n')
  const prepared = await prepareIntegration(dataDir, null, { ...job('sub-a', a, tip, tip), candidateRef: 'corral/candidates/op' })
  expect(await run('rev-parse', 'corral/candidates/op')).toBe(prepared.commitSha)
  expect(await run('rev-parse', 'delivery')).toBe(tip)
})

it('calls a submission it can\'t build failed, and leaves not reaching the remote as an error', async () => {
  const a = await commit('task-a', 'delivery', 'a.txt', 'a\n')
  expect(await prepareIntegration(dataDir, null, job('sub-a', a, '1'.repeat(40), tip))).toMatchObject({ status: 'failed', commitSha: null, error: expect.any(String) })
  await exec('git', ['config', 'remote.origin.url', '/nowhere'], { cwd: join(dataDir, 'repos', 'acme__app.git') })
  await expect(prepareIntegration(dataDir, null, job('sub-a', a, tip, tip))).rejects.toThrow()
})

it('calls a change the delivery already has empty', async () => {
  const a = await commit('task-a', 'delivery', 'a.txt', 'a\n')
  const copy = await commit('task-b', 'delivery', 'a.txt', 'a\n')
  const first = await integrate('sub-a', a, tip, tip)
  expect(await prepareIntegration(dataDir, null, job('sub-b', copy, tip, first))).toMatchObject({ status: 'empty' })
})

it('merges only the task\'s change when a rebase took its base out of the delivery\'s history', async () => {
  await commit('old-delivery', 'delivery', 'shared.txt', 'delivery\n')
  const base = await run('rev-parse', 'old-delivery')
  const head = await commit('task-a', 'old-delivery', 'a.txt', 'a\n')
  // The target moved and a developer resolved the file differently on the rebase
  const moved = await commit('moved', 'main', 'shared.txt', 'target and delivery\n')
  await run('branch', '--force', 'delivery', moved)
  const sha = await integrate('sub-a', head, base, moved)
  expect((await run('ls-tree', '--name-only', sha)).split('\n')).toContain('a.txt')
  expect(await run('show', `${sha}:shared.txt`)).toBe('target and delivery')
  expect(await run('rev-parse', `${sha}^`)).toBe(moved)
})
