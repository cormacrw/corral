import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { ToolOutcome } from './tool-server.ts'
import { convertToMp4 } from './video.ts'

// The images and videos an agent uploads to show in what it writes (D39):
// read from its disk by the runner, so the file never has to pass through the
// agent. Images go up as they are; a video other than MP4 goes up as an H.264
// MP4, which every browser plays, or as WebM when that can't be made.

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const VIDEO_MAX_BYTES = 25 * 1024 * 1024

const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ogv': 'video/ogg'
}

export interface MediaFile {
  fileName: string
  contentType: string
  dataBase64: string
}

const mb = (bytes: number) => `${bytes / 1024 / 1024} MB`

// The file at `given`, which must resolve (symlinks included) inside one of
// `roots`: the agent's working and scratch folders. `scratchDir` is where
// video transcoding places its temporary directory (never inside a git worktree).
export async function readMediaFile(roots: readonly string[], given: string, note: (text: string) => void = () => {}, scratchDir?: string): Promise<ToolOutcome> {
  if (!given) return { ok: false, error: 'Pass the absolute path of the image or video' }
  const path = isAbsolute(given) ? given : resolve(roots[0]!, given)
  const actual = await realpath(path).catch(() => null)
  if (!actual) return { ok: false, error: `No file at ${path}` }
  const realRoots = await Promise.all(roots.map(root => realpath(root).catch(() => null)))
  if (!realRoots.some(root => root && inside(root, actual))) return { ok: false, error: `Upload files from your working folder or scratch folder (${roots.join(' or ')})` }
  const info = await stat(actual).catch(() => null)
  if (!info?.isFile()) return { ok: false, error: `No file at ${path}` }
  const contentType = MEDIA_TYPES[extname(path).toLowerCase()]
  if (!contentType) return { ok: false, error: `${basename(path)} isn't an image or video Corral shows. Use PNG, JPEG, WebP, GIF, MP4 or WebM (other videos are converted).` }
  if (contentType.startsWith('image/')) {
    if (info.size > IMAGE_MAX_BYTES) return { ok: false, error: `Images are limited to ${mb(IMAGE_MAX_BYTES)}` }
    const data = await readFile(actual)
    if (data.length > IMAGE_MAX_BYTES) return { ok: false, error: `Images are limited to ${mb(IMAGE_MAX_BYTES)}` }
    return media(basename(path), contentType, data)
  }
  if (contentType !== 'video/mp4') {
    const scratch = scratchDir ?? realRoots.find(root => root && inside(root, actual)) ?? roots[0]!
    const converted = await convertToMp4(actual, scratch, VIDEO_MAX_BYTES)
    if (converted.ok) return media(converted.fileName, 'video/mp4', converted.data)
    // Only WebM plays without converting, in most browsers
    if (contentType !== 'video/webm') return { ok: false, error: `${basename(path)} could not be converted to MP4: ${converted.error}` }
    note(`Uploading ${basename(path)} as WebM, because it could not be converted to MP4: ${converted.error}`)
  }
  if (info.size > VIDEO_MAX_BYTES) return { ok: false, error: `Videos are limited to ${mb(VIDEO_MAX_BYTES)}` }
  const data = await readFile(actual)
  if (data.length > VIDEO_MAX_BYTES) return { ok: false, error: `Videos are limited to ${mb(VIDEO_MAX_BYTES)}` }
  return media(basename(path), contentType, data)
}

export function inside(root: string, path: string): boolean {
  const from = relative(root, path)
  return from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from)
}

function media(fileName: string, contentType: string, data: Buffer): ToolOutcome {
  return { ok: true, result: { fileName, contentType, dataBase64: data.toString('base64') } satisfies MediaFile }
}

// The input names of a tool's JSON Schema that are files on this runner,
// marked with x-corral-file (D39)
export const FILE_INPUT_MARK = 'x-corral-file'

export function fileInputs(inputSchema: Record<string, unknown>): string[] {
  const properties = inputSchema.properties
  if (typeof properties !== 'object' || properties === null) return []
  return Object.entries(properties as Record<string, unknown>)
    .filter(([, schema]) => typeof schema === 'object' && schema !== null && (schema as Record<string, unknown>)[FILE_INPUT_MARK] === true)
    .map(([name]) => name)
}

// A call's input with its file read and sent as `file`, or why it can't be.
// One file input per tool: `file` carries the first one given.
export async function withFile(input: unknown, names: readonly string[], roots: readonly string[], note?: (text: string) => void, scratchDir?: string): Promise<ToolOutcome> {
  const fields = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const name = names.find(n => typeof fields[n] === 'string')
  if (!name) return { ok: true, result: fields }
  const file = await readMediaFile(roots, fields[name] as string, note, scratchDir)
  if (!file.ok) return file
  return { ok: true, result: { ...fields, file: file.result } }
}
