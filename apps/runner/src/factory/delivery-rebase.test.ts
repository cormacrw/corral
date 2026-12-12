import { rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectDeliveryRebase, prepareDeliveryRebase, pushDeliveryRebase } from './delivery-rebase.ts'
import { exec } from '../stable/exec.ts'
import { barePath } from './layout.ts'
import { createTestDataDir, TEST_REPOSITORY as repository } from './test-repo.ts'

let dataDir: string
let origin: string

async function run(...args: string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...args], { cwd: origin })
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

async function commit(branch: string, file: string, text: string): Promise<string> {
  await run('checkout', '--quiet', branch)
  await writeFile(join(origin, file), text)
  await run('add', '.')
  await run('commit', '--quiet', '-m', `Change ${file}`)
  const head = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  return head
}

const prepare = (expectedHeadSha: string, ontoSha: string) => prepareDeliveryRebase(dataDir, null, { kind: 'delivery_rebase_prepare', repository, deliveryBranch: 'delivery', expectedHeadSha, ontoSha })
const push = (expectedHeadSha: string, ontoSha: string, candidateSha: string, reviewed?: boolean) => pushDeliveryRebase(dataDir, { kind: 'delivery_rebase_push', repository, deliveryBranch: 'delivery', targetBranch: 'main', expectedHeadSha, ontoSha, candidateSha, ...reviewed !== undefined && { reviewed } })
const inspect = (expectedHeadSha: string, candidateSha: string) => inspectDeliveryRebase(dataDir, { kind: 'delivery_rebase_inspect', repository, targetBranch: 'main', expectedHeadSha, candidateSha })

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_COUNT', '0')
  dataDir = await createTestDataDir()
  origin = join(dirname(dataDir), 'origin')
  await run('config', 'receive.denyCurrentBranch', 'ignore')
  await run('branch', 'delivery', 'main')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dirname(dataDir), { recursive: true, force: true })
})

it('rebases cleanly in isolation, leaving every shared ref alone until the push', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'target\n')
  const prepared = await prepare(head, onto)
  expect(prepared).toMatchObject({ status: 'rebased', files: [] })
  expect(await run('rev-parse', 'delivery')).toBe(head)
  expect((await exec('git', ['worktree', 'list', '--porcelain'], { cwd: barePath(dataDir, repository) })).stdout).not.toContain('corral-delivery-rebase')

  expect(await push(head, onto, prepared.commitSha!)).toMatchObject({ pushed: true, rejected: null })
  expect(await run('rev-parse', 'delivery')).toBe(prepared.commitSha)
  expect(await run('rev-parse', 'delivery^')).toBe(onto)
})

it('reports a conflict with its files and leaves nothing behind', async () => {
  await commit('main', 'shared.txt', 'line\n')
  await run('branch', '--force', 'delivery', 'main')
  const head = await commit('delivery', 'shared.txt', 'delivery\n')
  const onto = await commit('main', 'shared.txt', 'target\n')
  expect(await prepare(head, onto)).toMatchObject({ status: 'conflict', files: ['shared.txt'], commitSha: null })
  expect(await run('rev-parse', 'delivery')).toBe(head)
})

it('reports a delivery that is already on the target, and one that moved', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  expect(await prepare(head, await run('rev-parse', 'main'))).toMatchObject({ status: 'up_to_date', commitSha: head })
  const stale = await run('rev-parse', 'delivery^')
  expect(await prepare(stale, await run('rev-parse', 'main'))).toMatchObject({ status: 'moved' })
})

it('refuses to replace a moved delivery branch', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'target\n')
  const { commitSha } = await prepare(head, onto)
  const raced = await commit('delivery', 'raced.txt', 'raced\n')
  expect(await push(head, onto, commitSha!)).toMatchObject({ pushed: false, rejected: null })
  expect(await run('rev-parse', 'delivery')).toBe(raced)
})

it('rejects a candidate that drops target work, skips the target or merges it in', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'target\n')
  await run('checkout', '--quiet', '-b', 'candidate', onto)
  await run('cherry-pick', head)
  await run('rm', '--quiet', 'target.txt')
  await run('commit', '--quiet', '-m', 'Drop it')
  const dropped = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')

  expect((await push(head, onto, dropped)).rejected).toContain('target.txt')
  expect((await push(head, onto, head)).rejected).toContain(`isn't rebased onto ${onto}`)
  await run('branch', 'merged', head)
  await run('checkout', '--quiet', 'merged')
  await run('merge', '--quiet', '--no-ff', '-m', 'Merge main', 'main')
  const merged = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  expect((await push(head, onto, merged)).rejected).toContain('merge commits')
  expect(await run('rev-parse', 'delivery')).toBe(head)
})

// A candidate on the target that edits target.txt, which only the target changed
async function adaptedTargetFile() {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'read(i.project.id)\n')
  await run('checkout', '--quiet', '-b', 'candidate', onto)
  await run('cherry-pick', head)
  await writeFile(join(origin, 'target.txt'), 'read(i.project?.id)\n')
  await run('commit', '--quiet', '-am', 'Adapt it')
  const candidate = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  return { head, onto, candidate }
}

it('lets a change to a target-only file through only on a reviewed candidate', async () => {
  const { head, onto, candidate } = await adaptedTargetFile()
  expect((await push(head, onto, candidate)).rejected).toContain('target.txt')
  expect((await push(head, onto, candidate, false)).rejected).toContain('target.txt')
  expect(await run('rev-parse', 'delivery')).toBe(head)
  expect(await push(head, onto, candidate, true)).toMatchObject({ pushed: true, rejected: null })
  expect(await run('rev-parse', 'delivery')).toBe(candidate)
})

it('keeps refusing what no review can excuse', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'target\n')
  expect((await push(head, onto, head, true)).rejected).toContain(`isn't rebased onto ${onto}`)
  await run('branch', 'merged', head)
  await run('checkout', '--quiet', 'merged')
  await run('merge', '--quiet', '--no-ff', '-m', 'Merge main', 'main')
  const merged = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  expect((await push(head, onto, merged, true)).rejected).toContain('merge commits')
})

it('names each changed target-only file with its diff, and only those', async () => {
  const { head, candidate } = await adaptedTargetFile()
  const { targetFiles } = await inspect(head, candidate)
  expect(targetFiles.map(f => f.path)).toEqual(['target.txt'])
  expect(targetFiles[0]).toMatchObject({ truncated: false })
  expect(targetFiles[0]!.diff).toContain('-read(i.project.id)')
  expect(targetFiles[0]!.diff).toContain('+read(i.project?.id)')
})

it('finds nothing to show when the candidate leaves the target alone, and cuts a huge diff short', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'x\n')
  await run('checkout', '--quiet', '-b', 'candidate', onto)
  await run('cherry-pick', head)
  expect(await inspect(head, await run('rev-parse', 'HEAD'))).toEqual({ kind: 'delivery_rebase_inspect', targetFiles: [] })
  await writeFile(join(origin, 'target.txt'), 'y\n'.repeat(30_000))
  await run('commit', '--quiet', '-am', 'Rewrite it')
  const big = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  const { targetFiles } = await inspect(head, big)
  expect(targetFiles[0]).toMatchObject({ path: 'target.txt', truncated: true })
  expect(targetFiles[0]!.diff).toHaveLength(20_000)
})

it('rejects a candidate that undoes a rename only the target made', async () => {
  await commit('main', 'a.txt', 'a\n')
  await run('branch', '--force', 'delivery', 'main')
  const head = await commit('delivery', 'c.txt', 'delivery\n')
  await run('mv', 'a.txt', 'b.txt')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Rename a to b')
  const onto = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', '-b', 'candidate', onto)
  await run('cherry-pick', head)
  await run('mv', 'b.txt', 'a.txt')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Put it back')
  const undone = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  expect((await push(head, onto, undone)).rejected).toContain('b.txt')
  expect(await run('rev-parse', 'delivery')).toBe(head)
})

// The delivery edits a.txt, then the target renames it to b.txt
async function renamedUnderDelivery() {
  await commit('main', 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n')
  await run('branch', '--force', 'delivery', 'main')
  const head = await commit('delivery', 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\ndelivery\n')
  await run('mv', 'a.txt', 'b.txt')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Rename a to b')
  return { head, onto: await run('rev-parse', 'HEAD') }
}

it('publishes a clean rebase that follows the target renaming a file the delivery edited', async () => {
  const { head, onto } = await renamedUnderDelivery()
  const prepared = await prepare(head, onto)
  expect(prepared.status).toBe('rebased')
  expect(await push(head, onto, prepared.commitSha!)).toMatchObject({ pushed: true, rejected: null })
  expect(await run('show', 'delivery:b.txt')).toContain('delivery')
})

// Decided: both sides changed this file, but the rename is still target work,
// and moving the edit back to a.txt would drop it
it('rejects a candidate that reverts the target renaming a file the delivery edited', async () => {
  const { head, onto } = await renamedUnderDelivery()
  await run('checkout', '--quiet', '-b', 'candidate', onto)
  await run('mv', 'b.txt', 'a.txt')
  await writeFile(join(origin, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\ndelivery\n')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Back to a')
  const reverted = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  expect((await push(head, onto, reverted)).rejected).toContain('rename of a.txt to b.txt')
  expect(await run('rev-parse', 'delivery')).toBe(head)
})

it('leaves a rename both sides made to the reviewer', async () => {
  await commit('main', 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n')
  await run('branch', '--force', 'delivery', 'main')
  await run('checkout', '--quiet', 'delivery')
  await run('mv', 'a.txt', 'c.txt')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Rename a to c')
  const head = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  await run('mv', 'a.txt', 'b.txt')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Rename a to b')
  const onto = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', '-b', 'candidate', onto)
  await run('mv', 'b.txt', 'c.txt')
  await run('add', '.')
  await run('commit', '--quiet', '-m', 'Keep c')
  const candidate = await run('rev-parse', 'HEAD')
  await run('checkout', '--quiet', 'main')
  expect(await push(head, onto, candidate)).toMatchObject({ pushed: true, rejected: null })
})

it('accepts a candidate rebased onto a later target commit than asked', async () => {
  const head = await commit('delivery', 'delivery.txt', 'delivery\n')
  const onto = await commit('main', 'target.txt', 'one\n')
  const later = await commit('main', 'target.txt', 'two\n')
  const { commitSha } = await prepare(head, later)
  expect(await push(head, onto, commitSha!)).toMatchObject({ pushed: true })
})
