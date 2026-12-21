import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DESIGN_TOO_LARGE, DESIGN_VERSION_MAX_BYTES, megabytes } from '@corral/contracts'
import { exec } from './stable/exec.ts'

const BUNDLE_TOO_BIG = `Not submitted. The packed bundle is over ${megabytes(DESIGN_VERSION_MAX_BYTES)}; leave out what the prototype doesn't need.`

interface Bundle {
  realBundleDir: string
  bundleBytes: number
  files: number
}

// Both callers resolve the folder against their allowed roots first.
export async function inspectBundle(bundleDir: string, realBundleDir: string | null): Promise<{ ok: true, result: Bundle } | { ok: false, error: string }> {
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

  return { ok: true, result: { realBundleDir, bundleBytes, files: entries.filter(e => e.isFile()).length } }
}

export async function packBundle({ realBundleDir, files }: Bundle, screenshotBytes = 0): Promise<{ ok: true, result: { dataBase64: string, files: number } } | { ok: false, error: string }> {
  const scratch = await mkdtemp(join(tmpdir(), 'corral-bundle-'))
  try {
    const archive = join(scratch, 'bundle.tar')
    const tar = await exec('tar', ['-cf', archive, '-C', realBundleDir, '.'])
    if (tar.code !== 0) return { ok: false, error: `Corral could not pack the bundle: ${tar.stderr.trim() || 'tar is missing'}` }
    const packed = (await stat(archive)).size
    if (packed > DESIGN_VERSION_MAX_BYTES) return { ok: false, error: BUNDLE_TOO_BIG }
    if (packed + screenshotBytes > DESIGN_VERSION_MAX_BYTES) return { ok: false, error: DESIGN_TOO_LARGE }
    const data = await readFile(archive)
    return { ok: true, result: { dataBase64: data.toString('base64'), files } }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
