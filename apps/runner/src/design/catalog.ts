import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SETUP_STEP_TIMEOUTS, type DesignJob, type DesignJobResult } from '@corral/contracts'
import { inspectBundle, packBundle } from '../bundle.ts'
import { agentEnv } from '../stable/agent-process.ts'
import { exec } from '../stable/exec.ts'
import { openRepo } from '../stable/repos.ts'
import { errorText, exists } from '../stable/util.ts'
import { withCatalogWorktree } from './worktrees.ts'

type CatalogJob = Extract<DesignJob, { kind: 'catalog_build' }>
type Build = Extract<DesignJobResult, { kind: 'catalog_build' }>['build']
const LOG_CHARS = 16_384

export async function buildCatalog(dataDir: string, job: CatalogJob, signal: AbortSignal): Promise<Build> {
  let log = ''
  try {
    const repo = await openRepo(dataDir, job.repository, SETUP_STEP_TIMEOUTS).synced()
    signal.throwIfAborted()
    const dataBase64 = await withCatalogWorktree(repo, dataDir, job.commit, async (cwd) => {
      const run = async (command: string) => {
        // Merge stderr into stdout before streaming so the tail stays ordered
        // and bounded even for a very noisy build.
        const result = await exec('sh', ['-c', `exec 2>&1\n${command}`], {
          cwd, env: agentEnv(), signal, group: true, timeoutMs: job.timeoutSeconds * 1000,
          onStdout: (chunk) => { log = (log + chunk).slice(-LOG_CHARS) }
        })
        signal.throwIfAborted()
        if (result.code !== 0) throw new Error(result.stderr.trim() || `Command exited with code ${result.code}`)
      }
      if (await exists(join(cwd, 'package.json')) && !await exists(join(cwd, 'node_modules'))) {
        await run('pnpm install --frozen-lockfile')
      }
      await run(job.declaration.command)
      // Resolve the checkout first (e.g. macOS /tmp), then reject even a
      // symlink in the path to the declared folder.
      const folder = resolve(await realpath(cwd), job.declaration.folder)
      const actual = await realpath(folder).catch(() => null)
      if (actual && actual !== folder) throw new Error('Catalog folder path contains a symlink')
      const inspected = await inspectBundle(folder, actual)
      if (!inspected.ok) throw new Error(inspected.error)
      const packed = await packBundle(inspected.result)
      if (!packed.ok) throw new Error(packed.error)
      return packed.result.dataBase64
    })
    signal.throwIfAborted()
    return { status: 'succeeded', bundle: { dataBase64 }, log }
  } catch (error) {
    const reason = signal.aborted ? 'Runner stopped' : errorText(error) || 'Catalog build failed'
    return { status: 'failed', error: reason.slice(0, LOG_CHARS), log }
  }
}
