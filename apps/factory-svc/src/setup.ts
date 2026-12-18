import { AGENT_RUNTIMES, type AgentRuntime, type CliId } from '@corral/core'
import { GH_LOGIN_COMMAND, type CliStatus, type RepoCheck, type RepoChoice, type RepoList } from '@corral/contracts'
import { schema, type Executor } from '@corral/db'
import { sql } from 'drizzle-orm'
import { ApiFailure } from './errors.ts'
import type { RunnerHub } from './runner-hub.ts'

const CACHE_MS = 3 * 60 * 1000

async function projectsByRepository(db: Executor) {
  const rows = await db.select({ repository: schema.projects.repository, slug: schema.projects.slug, name: schema.projects.name })
    .from(schema.projects)
  return new Map(rows.map(r => [r.repository.toLowerCase(), { slug: r.slug, name: r.name }]))
}

// Repositories the runner's GitHub login can see (architecture.md, setup
// jobs). The list comes from the runner and is cached for a few minutes;
// which ones are already projects is always read fresh.
export class RepoCatalog {
  #cache: { at: number, result: Extract<RepoList, { signedIn: true }> } | null = null
  #loading: Promise<Extract<RepoList, { signedIn: true }> | null> | null = null
  #db: Executor
  #runner: RunnerHub

  constructor(db: Executor, runner: RunnerHub) {
    this.#db = db
    this.#runner = runner
  }

  async list(refresh = false): Promise<RepoList> {
    if (refresh || !this.#cache || Date.now() - this.#cache.at > CACHE_MS) {
      if (refresh || !this.#loading) {
        const load = this.#fetch().finally(() => {
          if (this.#loading === load) this.#loading = null
        })
        this.#loading = load
      }
      const loaded = await this.#loading
      if (!loaded) return { signedIn: false }
    }
    const cached = this.#cache?.result
    if (!cached) return { signedIn: false }
    const used = await projectsByRepository(this.#db)
    return {
      ...cached,
      repos: cached.repos.map((repo): RepoChoice => {
        const usedBy = used.get(repo.nameWithOwner.toLowerCase()) ?? null
        if (usedBy) return { ...repo, usedBy, selectable: false, reason: 'used_by_project' }
        return repo
      })
    }
  }

  async #fetch(): Promise<Extract<RepoList, { signedIn: true }> | null> {
    const result = await this.#runner.request({ kind: 'list_repos' })
    if (!result.signedIn) {
      this.#cache = null
      return null
    }
    const entry: Extract<RepoList, { signedIn: true }> = {
      signedIn: true,
      fetchedAt: new Date().toISOString(),
      repos: result.repos.map(r => ({ ...r, selectable: r.canPush, reason: r.canPush ? null : 'read_only', usedBy: null }))
    }
    this.#cache = { at: Date.now(), result: entry }
    return entry
  }
}

// The onboarding checks for one repository (design/onboarding.md step 2)
export async function checkRepository(db: Executor, runner: RunnerHub, repository: string, timeoutMs?: number): Promise<RepoCheck> {
  const [[usedBy], result] = await Promise.all([
    db.select({ slug: schema.projects.slug, name: schema.projects.name })
      .from(schema.projects)
      .where(sql`lower(${schema.projects.repository}) = ${repository.toLowerCase()}`)
      .limit(1),
    runner.request({ kind: 'check_repo', repository }, timeoutMs)
  ])

  const checks: RepoCheck['checks'] = [
    {
      id: 'can_push',
      ok: result.signedIn && result.found && result.canPush,
      title: 'Runner can push',
      detail: !result.signedIn
        ? `The runner isn’t signed in to GitHub. Run \`${GH_LOGIN_COMMAND}\`.`
        : !result.found
            ? 'The runner’s GitHub login can’t see this repository.'
            : result.canPush
              ? 'The login has write access, so agents can push branches and open PRs.'
              : 'Read-only access: agents couldn’t push branches or open PRs.'
    },
    {
      id: 'not_used',
      ok: usedBy === undefined,
      title: 'Not used by another project',
      detail: usedBy ? `Used by ${usedBy.name}.` : 'No other project points at this repository.'
    },
    {
      id: 'cloned',
      ok: result.cloned,
      title: 'Cloned on the runner',
      detail: result.cloned
        ? 'The default branch is fetched into the runner’s data volume.'
        : `The runner couldn’t clone it${result.error ? `: ${result.error}` : '.'}`
    }
  ]
  return { repository, defaultBranch: result.defaultBranch, checks, ready: checks.every(c => c.ok) }
}

const CLI_NAMES: Record<CliId, string> = { claude: 'Claude Code', codex: 'Codex CLI', antigravity: 'Antigravity CLI' }

export async function detectClis(runner: RunnerHub, refresh = true): Promise<CliStatus[]> {
  const result = await runner.detectClis(refresh)
  return result.clis.map(cli => ({ id: cli.id, name: CLI_NAMES[cli.id], version: cli.version, signedIn: cli.signedIn }))
}

// Agents can only be given a runtime whose CLI is installed on the runner.
// Signing in is checked by the run itself, so a lapsed login can be fixed
// without recreating the agent.
export async function requireRuntimeCli(runner: RunnerHub, runtime: AgentRuntime): Promise<void> {
  const id = AGENT_RUNTIMES[runtime]
  const cli = (await detectClis(runner, false)).find(c => c.id === id)
  if (!cli?.version) {
    const message = `${CLI_NAMES[id]} isn’t installed on the runner, so the ${runtime} runtime can’t be used`
    throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['runtime'], message }] })
  }
}
