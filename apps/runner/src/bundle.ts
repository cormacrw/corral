import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DESIGN_VERSION_MAX_BYTES } from '@corral/contracts'
import { exec } from './stable/exec.ts'

export type BundleFailure =
  | { ok: false, reason: 'folder' | 'index' | 'size' | 'combinedSize' }
  | { ok: false, reason: 'links', paths: string[] }
  | { ok: false, reason: 'tar', detail: string }

interface Bundle {
  realBundleDir: string
  bundleBytes: number
  files: number
}

// Both callers resolve the folder against their allowed roots first.
export async function inspectBundle(realBundleDir: string | null): Promise<{ ok: true, result: Bundle } | BundleFailure> {
  if (!realBundleDir || !(await stat(realBundleDir).catch(() => null))?.isDirectory()) return { ok: false, reason: 'folder' }
  if (!(await stat(join(realBundleDir, 'index.html')).catch(() => null))?.isFile()) {
    return { ok: false, reason: 'index' }
  }
  const entries = await readdir(realBundleDir, { recursive: true, withFileTypes: true })
  const links = entries.filter(e => e.isSymbolicLink())
  if (links.length > 0) return { ok: false, reason: 'links', paths: links.map(e => relative(realBundleDir, join(e.parentPath, e.name))) }

  // Sizes first: a folder holding node_modules must not reach tar or memory
  let bundleBytes = 0
  for (const entry of entries.filter(e => e.isFile())) {
    bundleBytes += (await stat(join(entry.parentPath, entry.name)).catch(() => null))?.size ?? 0
    if (bundleBytes > DESIGN_VERSION_MAX_BYTES) return { ok: false, reason: 'size' }
  }

  return { ok: true, result: { realBundleDir, bundleBytes, files: entries.filter(e => e.isFile()).length } }
}

export async function packBundle({ realBundleDir, files }: Bundle, screenshotBytes = 0): Promise<{ ok: true, result: { dataBase64: string, files: number } } | BundleFailure> {
  const scratch = await mkdtemp(join(tmpdir(), 'corral-bundle-'))
  try {
    const archive = join(scratch, 'bundle.tar')
    const tar = await exec('tar', ['-cf', archive, '-C', realBundleDir, '.'])
    if (tar.code !== 0) return { ok: false, reason: 'tar', detail: tar.stderr.trim() || 'tar is missing' }
    const packed = (await stat(archive)).size
    if (packed > DESIGN_VERSION_MAX_BYTES) return { ok: false, reason: 'size' }
    if (packed + screenshotBytes > DESIGN_VERSION_MAX_BYTES) return { ok: false, reason: 'combinedSize' }
    const data = await readFile(archive)
    return { ok: true, result: { dataBase64: data.toString('base64'), files } }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
