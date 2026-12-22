import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DESIGN_VERSION_MAX_BYTES, megabytes, SETUP_STEP_TIMEOUTS, type DesignJob, type DesignJobResult } from '@corral/contracts'
import { inspectBundle, packBundle, type BundleFailure } from '../bundle.ts'
import { agentEnv } from '../stable/agent-process.ts'
import { exec } from '../stable/exec.ts'
import { openRepo } from '../stable/repos.ts'
import { errorText, exists } from '../stable/util.ts'
import { withCatalogWorktree } from './worktrees.ts'

type CatalogJob = Extract<DesignJob, { kind: 'catalog_build' }>
type Build = Extract<DesignJobResult, { kind: 'catalog_build' }>['build']
const LOG_CHARS = 16_384

function catalogError(failure: BundleFailure, folder: string): string {
  switch (failure.reason) {
    case 'folder': return `The build did not produce the catalog folder ${folder}.`
    case 'index': return `The catalog folder ${folder} has no index.html at its root.`
    case 'links': return `The catalog folder ${folder} contains symlinks: ${failure.paths.join(', ')}.`
    case 'combinedSize':
    case 'size': return `The catalog bundle from ${folder} exceeds ${megabytes(DESIGN_VERSION_MAX_BYTES)}.`
    case 'tar': return `Could not pack the catalog folder ${folder}: ${failure.detail}`
  }
}

type Declaration = CatalogJob['declaration']
export type CatalogBuild = Build

// Runs the declared command in `cwd` and packs its folder with D20's checks,
// for a fresh catalog worktree and a session's own worktree alike
export async function buildIn(cwd: string, declaration: Declaration, timeoutSeconds: number, signal: AbortSignal): Promise<Build> {
  let log = ''
  try {
    const { command, folder } = declaration
    // Install and build share one process group and timeout. A failed
    // install must stop the script before the declared command runs.
    const install = await exists(join(cwd, 'package.json')) && !await exists(join(cwd, 'node_modules'))
      ? 'pnpm install --frozen-lockfile || exit $?\n'
      : ''
    // Merge stderr into stdout so the bounded log tail stays ordered.
    const result = await exec('sh', ['-c', `exec 2>&1\n${install}${command}`], {
      cwd, env: agentEnv(), signal, group: true, timeoutMs: timeoutSeconds * 1000,
      onStdout: (chunk) => { log = (log + chunk).slice(-LOG_CHARS) }
    })
    signal.throwIfAborted()
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Command exited with code ${result.code}`)
    // Resolve the checkout first (e.g. macOS /tmp), then reject even a
    // symlink in the path to the declared folder.
    const path = resolve(await realpath(cwd), folder)
    const actual = await realpath(path).catch(() => null)
    if (actual && actual !== path) throw new Error(`The catalog folder path ${folder} contains a symlink.`)
    const inspected = await inspectBundle(actual)
    if (!inspected.ok) throw new Error(catalogError(inspected, folder))
    const packed = await packBundle(inspected.result)
    if (!packed.ok) throw new Error(catalogError(packed, folder))
    signal.throwIfAborted()
    return { status: 'succeeded', bundle: { dataBase64: packed.result.dataBase64 }, log }
  } catch (error) {
    return failed(error, signal, log)
  }
}

function failed(error: unknown, signal: AbortSignal, log: string): Build {
  const reason = signal.aborted ? 'Runner stopped' : errorText(error) || 'Catalog build failed'
  return { status: 'failed', error: reason.slice(0, LOG_CHARS), log }
}

export async function buildCatalog(dataDir: string, job: CatalogJob, signal: AbortSignal): Promise<Build> {
  try {
    const repo = await openRepo(dataDir, job.repository, SETUP_STEP_TIMEOUTS).synced()
    signal.throwIfAborted()
    return await withCatalogWorktree(repo, dataDir, job.commit, cwd => buildIn(cwd, job.declaration, job.timeoutSeconds, signal))
  } catch (error) {
    return failed(error, signal, '')
  }
}
