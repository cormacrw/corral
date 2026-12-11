import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { DESIGN_TOO_LARGE, DESIGN_VERSION_MAX_BYTES, megabytes, RUNNER_MAX_MESSAGE_BYTES, type DesignForAgent } from '@corral/contracts'
import { exec } from '../stable/exec.ts'
import { inside } from '../stable/media-file.ts'

// Safety caps on untrusted design bundle archives before invoking tar
const MAX_ARCHIVE_FILES = 10_000
const MAX_EXTRACTED_BYTES = DESIGN_VERSION_MAX_BYTES * 2

// PAX extended header records ("<len> <key>=<value>\n"), as key to value
function paxRecords(payload: Buffer): Map<string, string> | null {
  const records = new Map<string, string>()
  let at = 0
  while (at < payload.length) {
    if (payload[at] === 0) break
    const space = payload.indexOf(0x20, at)
    if (space < 0) return null
    const length = Number(payload.subarray(at, space).toString('ascii'))
    if (!Number.isInteger(length) || length <= space - at || at + length > payload.length) return null
    const record = payload.subarray(space + 1, at + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals < 0) return null
    records.set(record.slice(0, equals), record.slice(equals + 1))
    at += length
  }
  return records
}

// Inspects a POSIX/ustar tar buffer before extraction so symlinks, hardlinks,
// device nodes, absolute paths, path traversal, and zip-bomb payloads are
// rejected across both GNU and BSD tar implementations. PAX ('x') and GNU
// long-name ('L') headers are read, so the name checked is the one tar
// extracts to.
function validateTarArchive(data: Buffer): string | null {
  if (data.length < 512) return 'Archive is truncated or not a tar file'
  let offset = 0
  let files = 0
  let totalBytes = 0
  let zeroBlocks = 0
  // What the last PAX or long-name header says about the next entry
  let nextName: string | null = null
  let nextSize: number | null = null
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) {
      zeroBlocks += 1
      offset += 512
      if (zeroBlocks >= 2) break
      continue
    }
    zeroBlocks = 0
    const nameField = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefixField = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const headerName = prefixField ? `${prefixField}/${nameField}` : nameField
    const typeFlag = header[156]!
    const type = typeFlag === 0 ? '0' : String.fromCharCode(typeFlag)
    const sizeRaw = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const headerSize = sizeRaw ? parseInt(sizeRaw, 8) : 0
    if (!Number.isFinite(headerSize) || headerSize < 0) return 'Invalid tar entry size'
    const dataStart = offset + 512
    if (type === 'x' || type === 'g' || type === 'L') {
      if (dataStart + headerSize > data.length) return 'Archive is truncated'
      const payload = data.subarray(dataStart, dataStart + headerSize)
      if (type === 'L') {
        nextName = payload.toString('utf8').replace(/\0.*$/s, '')
      } else {
        const records = paxRecords(payload)
        if (!records) return 'Archive has a malformed PAX header'
        // A global header would rename or resize every later entry
        if (type === 'g' && (records.has('path') || records.has('size') || records.has('linkpath'))) return 'Archive has a global PAX header that renames entries'
        if (records.has('path')) nextName = records.get('path')!
        if (records.has('size')) {
          const size = Number(records.get('size'))
          if (!Number.isSafeInteger(size) || size < 0) return 'Invalid tar entry size'
          nextSize = size
        }
      }
      offset = dataStart + Math.ceil(headerSize / 512) * 512
      continue
    }
    const entryName = nextName ?? headerName
    const size = nextSize ?? headerSize
    nextName = null
    nextSize = null
    // Allow regular files ('0') and directories ('5') only
    if (type !== '0' && type !== '5') {
      return `Archive contains unsupported entry type "${type}" (${entryName})`
    }
    if (entryName.startsWith('/') || entryName.split('/').includes('..')) {
      return `Archive entry escapes bundle directory: ${entryName}`
    }
    files += 1
    totalBytes += size
    if (files > MAX_ARCHIVE_FILES) return `Archive has too many entries (limit ${MAX_ARCHIVE_FILES})`
    if (totalBytes > MAX_EXTRACTED_BYTES) return `Archive extracts past the size limit (${megabytes(MAX_EXTRACTED_BYTES)})`
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  if (nextName !== null || nextSize !== null) return 'Archive ends after an extended header'
  if (files === 0) return 'Archive contains no files'
  return null
}

// What get_design returns once saved: the file contents swapped for their paths
export interface SavedDesign extends Omit<DesignForAgent, 'screenshots' | 'bundle'> {
  dir: string
  specPath: string
  screenshots: { fileName: string, contentType: string, path: string }[]
  bundle: { archive: string, dir: string, index: string }
}

// Writes a design version into the agent's scratch folder, outside the
// repository: design.md, the screenshots and the static bundle, extracted,
// all read-only, since they're a reference and not the agent's to change.
// The bundle is untrusted (D20): it's only unpacked here, never run by Corral.
export async function saveDesign(scratchDir: string, design: DesignForAgent): Promise<{ ok: true, result: SavedDesign } | { ok: false, error: string }> {
  const dir = join(scratchDir, 'designs', `${basename(design.taskRef)}-v${design.version}`)
  // An earlier copy is read-only
  await removeScratch(dir)
  const shots = join(dir, 'screenshots')
  const bundleDir = join(dir, 'bundle')
  await mkdir(shots, { recursive: true })
  await mkdir(bundleDir, { recursive: true })

  const specPath = join(dir, 'design.md')
  await writeFile(specPath, design.spec)
  const screenshots: SavedDesign['screenshots'] = []
  for (const [i, shot] of design.screenshots.entries()) {
    // Two screenshots may share a name; neither may leave the folder
    const path = join(shots, `${String(i + 1).padStart(2, '0')}-${basename(shot.fileName)}`)
    await writeFile(path, Buffer.from(shot.dataBase64, 'base64'))
    screenshots.push({ fileName: shot.fileName, contentType: shot.contentType, path })
  }
  const archive = join(dir, 'bundle.tar')
  const archiveBytes = Buffer.from(design.bundle.dataBase64, 'base64')
  const invalid = validateTarArchive(archiveBytes)
  if (invalid) {
    await removeScratch(dir)
    return { ok: false, error: `Corral could not extract the design bundle: ${invalid}` }
  }
  await writeFile(archive, archiveBytes)
  // Validated above, and tar still drops ownership/permissions
  const untar = await exec('tar', ['-xf', archive, '-C', bundleDir, '--no-same-owner', '--no-same-permissions'])
  if (untar.code !== 0) {
    await removeScratch(dir)
    return { ok: false, error: `Corral could not extract the design bundle: ${untar.stderr.trim() || 'tar is missing'}` }
  }
  const locked = await exec('chmod', ['-R', 'a-w', dir])
  if (locked.code !== 0) {
    await removeScratch(dir)
    return { ok: false, error: `Corral could not lock the design folder read-only: ${locked.stderr.trim() || 'chmod failed'}` }
  }

  return { ok: true, result: { ...design, dir, specPath, screenshots, bundle: { archive, dir: bundleDir, index: join(bundleDir, 'index.html') } } }
}

// Removes a folder that may hold a read-only design copy, which plain rm
// can't empty: a run's or session's scratch folder, or an earlier copy.
// Tries plain rm first so normal writable scratch folders skip spawning chmod.
export async function removeScratch(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EACCES' && code !== 'EPERM') throw error
    await exec('chmod', ['-R', 'u+w', path])
    await rm(path, { recursive: true, force: true })
  }
}

// What submit_design sends the server (D20): the bundle as a tar,
// design.md as text and the screenshots, all as base64
interface DesignSubmission {
  bundle: { dataBase64: string, files: number }
  spec: string
  screenshots: { fileName: string, contentType: string, dataBase64: string }[]
}

// With the design version's limit, these keep the base64 message under the
// socket's limit
export const MAX_SPEC_BYTES = RUNNER_MAX_MESSAGE_BYTES / 20
export const MAX_SCREENSHOT_BYTES = RUNNER_MAX_MESSAGE_BYTES / 10
const BUNDLE_TOO_BIG = `Not submitted. The packed bundle is over ${megabytes(DESIGN_VERSION_MAX_BYTES)}; leave out what the prototype doesn't need.`
const SCREENSHOT_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

// Reads what the designer passed to submit_design and packs the bundle.
// The bundle must have index.html at its root and no symlinks, so it works
// as static files on their own and can't point outside itself when unpacked.
// Every path (bundleDir, specPath, screenshots) must resolve inside allowedRoots.
export async function packDesign(baseDir: string, input: Record<string, unknown>, allowedRoots: readonly string[] = [baseDir]): Promise<{ ok: true, result: DesignSubmission } | { ok: false, error: string }> {
  const at = (given: unknown) => isAbsolute(String(given)) ? String(given) : resolve(baseDir, String(given))
  const realRoots = (await Promise.all(allowedRoots.map(root => realpath(root).catch(() => null)))).filter((r): r is string => r !== null)
  const contained = async (path: string): Promise<string | null> => {
    const actual = await realpath(path).catch(() => null)
    if (!actual) return null
    return realRoots.some(root => inside(root, actual)) ? actual : null
  }
  const bundleDir = at(input.bundleDir ?? '')
  const realBundleDir = input.bundleDir ? await contained(bundleDir) : null
  if (!realBundleDir || !(await stat(realBundleDir).catch(() => null))?.isDirectory()) return { ok: false, error: `Not submitted. No bundle folder at ${bundleDir}. Build the static bundle the way the project documents and pass its folder.` }
  if (!(await stat(join(realBundleDir, 'index.html')).catch(() => null))?.isFile()) {
    return { ok: false, error: `Not submitted. The bundle has no index.html at its root (${join(bundleDir, 'index.html')}). Pass the folder that holds index.html and its assets, with relative paths.` }
  }
  const entries = await readdir(realBundleDir, { recursive: true, withFileTypes: true })
  const links = entries.filter(e => e.isSymbolicLink())
  if (links.length > 0) return { ok: false, error: `Not submitted. The bundle can't contain symlinks: ${links.map(e => relative(realBundleDir, join(e.parentPath, e.name))).join(', ')}. Copy the files in instead.` }

  // Sizes first: a folder holding node_modules must not reach tar or memory
  let bundleBytes = 0
  for (const entry of entries.filter(e => e.isFile())) {
    bundleBytes += (await stat(join(entry.parentPath, entry.name)).catch(() => null))?.size ?? 0
    if (bundleBytes > DESIGN_VERSION_MAX_BYTES) return { ok: false, error: BUNDLE_TOO_BIG }
  }

  const specPath = at(input.specPath ?? '')
  const realSpecPath = input.specPath ? await contained(specPath) : null
  const specSize = realSpecPath ? (await stat(realSpecPath).catch(() => null))?.size ?? 0 : 0
  if (specSize > MAX_SPEC_BYTES) return { ok: false, error: `Not submitted. ${specPath} is over ${megabytes(MAX_SPEC_BYTES)}; design.md is a spec, not a place for assets.` }
  const spec = realSpecPath ? await readFile(realSpecPath, 'utf8').catch(() => null) : null
  if (!spec?.trim()) return { ok: false, error: `Not submitted. No design.md at ${specPath}. Write the spec and pass its path.` }

  const paths = Array.isArray(input.screenshots) ? input.screenshots.map(at) : []
  if (paths.length === 0) return { ok: false, error: 'Not submitted. Pass at least one screenshot per screen.' }
  const screenshots = []
  let screenshotBytes = 0
  for (const path of paths) {
    const contentType = SCREENSHOT_TYPES[extname(path).toLowerCase()]
    if (!contentType) return { ok: false, error: `Not submitted. ${path} isn't a PNG, JPEG or WebP screenshot.` }
    const realShot = await contained(path)
    if (!realShot) return { ok: false, error: `Not submitted. No screenshot at ${path}.` }
    const size = (await stat(realShot).catch(() => null))?.size ?? 0
    screenshotBytes += size
    if (size > MAX_SCREENSHOT_BYTES) return { ok: false, error: `Not submitted. ${path} is over ${megabytes(MAX_SCREENSHOT_BYTES)}; capture a smaller screenshot.` }
    // The server takes a version only up to this, bundle and screenshots together
    if (bundleBytes + screenshotBytes > DESIGN_VERSION_MAX_BYTES) return { ok: false, error: DESIGN_TOO_LARGE }
    const data = await readFile(realShot).catch(() => null)
    if (!data) return { ok: false, error: `Not submitted. No screenshot at ${path}.` }
    screenshots.push({ fileName: basename(path), contentType, dataBase64: data.toString('base64') })
  }

  const scratch = await mkdtemp(join(tmpdir(), 'corral-bundle-'))
  try {
    const archive = join(scratch, 'bundle.tar')
    const tar = await exec('tar', ['-cf', archive, '-C', realBundleDir, '.'])
    if (tar.code !== 0) return { ok: false, error: `Corral could not pack the bundle: ${tar.stderr.trim() || 'tar is missing'}` }
    const packed = (await stat(archive)).size
    if (packed > DESIGN_VERSION_MAX_BYTES) return { ok: false, error: BUNDLE_TOO_BIG }
    if (packed + screenshotBytes > DESIGN_VERSION_MAX_BYTES) return { ok: false, error: DESIGN_TOO_LARGE }
    const data = await readFile(archive)
    return { ok: true, result: { bundle: { dataBase64: data.toString('base64'), files: entries.filter(e => e.isFile()).length }, spec, screenshots } }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
