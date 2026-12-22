import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESIGN_TOO_LARGE, DESIGN_VERSION_MAX_BYTES, RUNNER_MAX_MESSAGE_BYTES } from '@corral/contracts'
import { MAX_SCREENSHOT_BYTES, MAX_SPEC_BYTES, packDesign, saveDesign, type SavedDesign } from './designs.ts'
import { pinnedDesignNote } from './run-prompt.ts'
import { exec } from '../stable/exec.ts'

describe('saveDesign', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'corral-design-'))
  })

  afterEach(async () => {
    await exec('chmod', ['-R', 'u+w', root])
    await rm(root, { recursive: true, force: true })
  })

  const versionFields = { title: 'Login', status: 'approved', branch: 'corral/COR-7', commitSha: 'abc', pinnedScreens: null, session: null, pinnedStories: null } as const

  async function bundle(files: Record<string, string>): Promise<string> {
    const src = join(root, 'src')
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(src, name, '..'), { recursive: true })
      await writeFile(join(src, name), text)
    }
    const archive = join(root, 'bundle.tar')
    expect((await exec('tar', ['-cf', archive, '-C', src, '.'])).code).toBe(0)
    return (await readFile(archive)).toString('base64')
  }

  it('writes the spec and screenshots and extracts the bundle into the scratch folder', async () => {
    const scratch = join(root, 'scratch')
    const saved = await saveDesign(scratch, {
      ...versionFields,
      taskRef: 'COR-7',
      version: 2,
      spec: '# Login\n\n## Screens\n- login\n',
      screenshots: [
        { fileName: 'login.png', contentType: 'image/png', dataBase64: Buffer.from('png-1').toString('base64') },
        { fileName: 'login.png', contentType: 'image/png', dataBase64: Buffer.from('png-2').toString('base64') }
      ],
      bundle: { dataBase64: await bundle({ 'index.html': '<h1>Login</h1>', 'assets/app.js': 'console.log(1)' }) }
    })
    expect(saved.ok).toBe(true)
    const dir = join(scratch, 'designs', 'COR-7-v2')
    const result = (saved as { result: unknown }).result
    expect(result).toEqual({
      ...versionFields,
      taskRef: 'COR-7',
      version: 2,
      spec: '# Login\n\n## Screens\n- login\n',
      dir,
      specPath: join(dir, 'design.md'),
      screenshots: [
        { fileName: 'login.png', contentType: 'image/png', path: join(dir, 'screenshots', '01-login.png') },
        { fileName: 'login.png', contentType: 'image/png', path: join(dir, 'screenshots', '02-login.png') }
      ],
      bundle: { archive: join(dir, 'bundle.tar'), dir: join(dir, 'bundle'), index: join(dir, 'bundle', 'index.html') }
    })
    expect(await readFile(join(dir, 'design.md'), 'utf8')).toContain('## Screens')
    expect(await readFile(join(dir, 'screenshots', '02-login.png'), 'utf8')).toBe('png-2')
    expect(await readFile(join(dir, 'bundle', 'index.html'), 'utf8')).toBe('<h1>Login</h1>')
    expect(await readFile(join(dir, 'bundle', 'assets', 'app.js'), 'utf8')).toBe('console.log(1)')

    // Everything is read-only: a reference, not the agent's to change
    const entries = await readdir(dir, { recursive: true })
    for (const path of [dir, ...entries.map(e => join(dir, e))]) expect((await stat(path)).mode & 0o222, path).toBe(0)
  })

  it('replaces an earlier read-only copy of the same version', async () => {
    const scratch = join(root, 'scratch')
    const design = (spec: string) => ({ ...versionFields, taskRef: 'COR-7', version: 1, spec, screenshots: [], bundle: { dataBase64: '' } })
    const archive = await bundle({ 'index.html': '<h1>Login</h1>' })
    expect(await saveDesign(scratch, { ...design('first'), bundle: { dataBase64: archive } })).toMatchObject({ ok: true })
    expect(await saveDesign(scratch, { ...design('second'), bundle: { dataBase64: archive } })).toMatchObject({ ok: true })
    expect(await readFile(join(scratch, 'designs', 'COR-7-v1', 'design.md'), 'utf8')).toBe('second')
  })

  // D41: a Design session's component version, pinned by component and story
  it('saves a session version under the session and names each pinned story\'s screenshot', async () => {
    const scratch = join(root, 'scratch')
    const sessionId = '0f3c9a12-5b6d-4e7f-8a9b-0c1d2e3f4a5b'
    const saved = await saveDesign(scratch, {
      ...versionFields,
      taskRef: null,
      session: { id: sessionId, title: 'Buttons' },
      pinnedStories: [{ componentId: 'button', storyIds: ['primary', 'disabled'] }],
      version: 3,
      spec: '# Design v3',
      screenshots: [{ fileName: 'button--primary.png', contentType: 'image/png', dataBase64: Buffer.from('png').toString('base64') }],
      bundle: { dataBase64: await bundle({ 'index.html': '<h1>Catalog</h1>' }) }
    })
    expect(saved.ok).toBe(true)
    const design = (saved as { result: SavedDesign }).result
    expect(design.dir).toBe(join(scratch, 'designs', 'session-0f3c9a12-v3'))
    expect(await readFile(join(design.dir, 'bundle', 'index.html'), 'utf8')).toBe('<h1>Catalog</h1>')

    const note = pinnedDesignNote({ taskRef: 'APP-4' } as Parameters<typeof pinnedDesignNote>[0], { ok: true, design })
    expect(note).toContain(sessionId)
    expect(note).toContain('button/primary')
    expect(note).toContain('button/disabled')
    expect(note).toContain(join(design.dir, 'screenshots'))
  })

  it('reports a bundle that isn\'t a tar', async () => {
    const saved = await saveDesign(join(root, 'scratch'), { ...versionFields, taskRef: 'COR-7', version: 1, spec: '', screenshots: [], bundle: { dataBase64: Buffer.from('not a tar').toString('base64') } })
    expect(saved).toMatchObject({ ok: false, error: expect.stringContaining('could not extract the design bundle') })
  })
})

// D20: what submit_design reads and packs before it pushes
describe('packDesign', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'corral-pack-'))
    await mkdir(join(root, 'dist', 'assets'), { recursive: true })
    await writeFile(join(root, 'dist', 'index.html'), '<h1>Login</h1>')
    await writeFile(join(root, 'dist', 'assets', 'app.js'), 'console.log(1)')
    await writeFile(join(root, 'design.md'), '# Login\n')
    await writeFile(join(root, 'login-desktop.png'), 'png')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const input = (over: Record<string, unknown> = {}) => ({ bundleDir: join(root, 'dist'), specPath: join(root, 'design.md'), screenshots: [join(root, 'login-desktop.png')], ...over })

  describe('size limits', () => {
    const sized = (path: string, bytes: number) => truncate(path, bytes)

    it('refuses an oversized bundle before running tar', async () => {
      await writeFile(join(root, 'dist', 'huge.bin'), '')
      await sized(join(root, 'dist', 'huge.bin'), DESIGN_VERSION_MAX_BYTES + 1)
      // Sparse, so a tar of it would take no time: tar failing proves it never ran
      await writeFile(join(root, 'tar'), '#!/bin/sh\ntouch "$0.ran"\nexit 1\n')
      await chmod(join(root, 'tar'), 0o755)
      vi.stubEnv('PATH', `${root}:${process.env.PATH}`)
      try {
        expect(await packDesign(root, input())).toEqual({ ok: false, error: expect.stringContaining('over 25 MB') })
        expect(await stat(join(root, 'tar.ran')).catch(() => null)).toBeNull()
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('refuses one screenshot over the limit without reading it', async () => {
      await sized(join(root, 'login-desktop.png'), MAX_SCREENSHOT_BYTES + 1)
      expect(await packDesign(root, input())).toEqual({ ok: false, error: expect.stringContaining('over 10 MB') })
    })

    it('refuses a version whose screenshots take it over the server\'s limit', async () => {
      const screenshots: string[] = []
      for (let i = 0; i < 5; i++) {
        screenshots.push(join(root, `s${i}.png`))
        await writeFile(screenshots[i]!, '')
        await sized(screenshots[i]!, MAX_SCREENSHOT_BYTES)
      }
      expect(await packDesign(root, input({ screenshots }))).toEqual({ ok: false, error: DESIGN_TOO_LARGE })
    })

    it('refuses an oversized spec', async () => {
      await sized(join(root, 'design.md'), MAX_SPEC_BYTES + 1)
      expect(await packDesign(root, input())).toEqual({ ok: false, error: expect.stringContaining('over 5 MB') })
    })

    it('stays under the socket limit at every maximum at once', () => {
      const base64 = (bytes: number) => bytes * 4 / 3
      expect(base64(DESIGN_VERSION_MAX_BYTES) + MAX_SPEC_BYTES).toBeLessThan(RUNNER_MAX_MESSAGE_BYTES)
    })
  })

  it('packs the bundle as a tar with index.html at its root, with the spec and screenshots', async () => {
    const packed = await packDesign(root, input())
    if (!packed.ok) throw new Error(packed.error)
    expect(packed.result).toMatchObject({ spec: '# Login\n', bundle: { files: 2 }, screenshots: [{ fileName: 'login-desktop.png', contentType: 'image/png', dataBase64: Buffer.from('png').toString('base64') }] })
    const archive = join(root, 'out.tar')
    await writeFile(archive, Buffer.from(packed.result.bundle.dataBase64, 'base64'))
    const listed = await exec('tar', ['-tf', archive])
    expect(listed.stdout.split('\n')).toEqual(expect.arrayContaining(['./index.html', './assets/app.js']))
  })

  it('resolves relative paths against the worktree', async () => {
    expect(await packDesign(root, input({ bundleDir: 'dist', specPath: 'design.md', screenshots: ['login-desktop.png'] }))).toMatchObject({ ok: true })
  })

  it('rejects a bundle without index.html at its root, naming where it looked', async () => {
    await mkdir(join(root, 'nested', 'dist'), { recursive: true })
    await writeFile(join(root, 'nested', 'dist', 'index.html'), '<h1>Login</h1>')
    expect(await packDesign(root, input({ bundleDir: join(root, 'nested') }))).toEqual({ ok: false, error: expect.stringContaining(join(root, 'nested', 'index.html')) })
  })

  it('rejects a missing folder, symlinks, a missing spec and non-image screenshots', async () => {
    expect(await packDesign(root, input({ bundleDir: join(root, 'nope') }))).toMatchObject({ ok: false, error: expect.stringContaining('No bundle folder') })
    expect(await packDesign(root, input({ specPath: join(root, 'missing.md') }))).toMatchObject({ ok: false, error: expect.stringContaining('No design.md') })
    expect(await packDesign(root, input({ screenshots: [] }))).toMatchObject({ ok: false, error: expect.stringContaining('at least one screenshot') })
    expect(await packDesign(root, input({ screenshots: [join(root, 'design.md')] }))).toMatchObject({ ok: false, error: expect.stringContaining('isn\'t a PNG') })
    await symlink('/etc/passwd', join(root, 'dist', 'leak.txt'))
    expect(await packDesign(root, input())).toMatchObject({ ok: false, error: expect.stringContaining('can\'t contain symlinks: leak.txt') })
  })
})
