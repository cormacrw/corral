import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileInputs, withFile } from './media-file.ts'
import { convertToMp4 } from './video.ts'

vi.mock('./video.ts', () => ({ convertToMp4: vi.fn() }))

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

let base: string
let work: string
let scratch: string
let outside: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'media-file-'))
  work = join(base, 'work')
  scratch = join(base, 'scratch')
  outside = join(base, 'outside')
  await Promise.all([mkdir(work), mkdir(scratch), mkdir(outside)])
})

afterEach(async () => {
  vi.resetAllMocks()
  await rm(base, { recursive: true, force: true })
})

describe('withFile', () => {
  it('sends the file at the path with the call, from either folder', async () => {
    await writeFile(join(scratch, 'shot.png'), PNG)
    const read = await withFile({ path: join(scratch, 'shot.png'), name: 'Shot' }, ['path'], [work, scratch])
    expect(read).toEqual({ ok: true, result: { path: join(scratch, 'shot.png'), name: 'Shot', file: { fileName: 'shot.png', contentType: 'image/png', dataBase64: PNG.toString('base64') } } })
  })

  it('refuses a file outside the agent\'s folders, including through a symlink', async () => {
    await writeFile(join(outside, 'secret.png'), PNG)
    await symlink(join(outside, 'secret.png'), join(work, 'link.png'))
    for (const path of [join(outside, 'secret.png'), join(work, 'link.png')]) {
      expect(await withFile({ path }, ['path'], [work, scratch])).toMatchObject({ ok: false, error: expect.stringContaining('working folder or scratch folder') })
    }
  })

  it('refuses what Corral wouldn\'t show', async () => {
    await writeFile(join(work, 'notes.html'), '<script>')
    expect(await withFile({ path: join(work, 'notes.html') }, ['path'], [work])).toMatchObject({ ok: false })
  })

  it('sends a video other than MP4 as the MP4 it converts to, and WebM as it is when that fails', async () => {
    await writeFile(join(work, 'demo.webm'), 'webm bytes')
    vi.mocked(convertToMp4).mockResolvedValueOnce({ ok: true, fileName: 'demo.mp4', data: Buffer.from('mp4 bytes') })
    expect(await withFile({ path: join(work, 'demo.webm') }, ['path'], [work])).toMatchObject({ ok: true, result: { file: { fileName: 'demo.mp4', contentType: 'video/mp4' } } })

    vi.mocked(convertToMp4).mockResolvedValueOnce({ ok: false, error: 'ffmpeg is not installed on this runner' })
    const note = vi.fn()
    expect(await withFile({ path: join(work, 'demo.webm') }, ['path'], [work], note)).toMatchObject({ ok: true, result: { file: { fileName: 'demo.webm', contentType: 'video/webm' } } })
    expect(note).toHaveBeenCalledWith(expect.stringContaining('ffmpeg is not installed'))
  })

  it('passes a call with no file through untouched', async () => {
    expect(await withFile({ name: 'x' }, ['path'], [work])).toEqual({ ok: true, result: { name: 'x' } })
  })
})

describe('fileInputs', () => {
  it('finds the inputs a tool\'s JSON Schema marks as files', () => {
    expect(fileInputs({ type: 'object', properties: { path: { 'type': 'string', 'x-corral-file': true }, name: { type: 'string' } } })).toEqual(['path'])
    expect(fileInputs({ type: 'object' })).toEqual([])
  })
})
