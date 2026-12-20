import type { LibrarySource, LibraryStagedItem } from '@corral/contracts'
import { clip } from '@corral/core'
import { schema, type Database, type Executor } from '@corral/db'
import { and, asc, count, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { createHash } from 'node:crypto'
import { LibraryError } from './pages.ts'

const { libraryItems: items, libraryProjects: projects, librarySources: sources } = schema

// Where information comes from (D38, docs/library.md §Sources). A source kind
// is one sync function: given where the last sync got to, it returns what
// to stage and where it got to now. Adding Slack or Jira is adding a kind.

// GitHub's REST API, read through a runner's `gh` (D8): Library never holds
// a credential
export interface GitHubReader {
  read(path: string): Promise<unknown>
}

export interface StagedInput {
  externalId: string
  kind: string
  title: string
  url: string | null
  state: string | null
  payload: Record<string, unknown>
}

interface SyncContext {
  repository: string
  branch: string
  cursor: Record<string, unknown> | null
  github: GitHubReader
}

interface SourceKind {
  sync(context: SyncContext): Promise<{ items: StagedInput[], cursor: Record<string, unknown> }>
}

// How many PRs a first sync stages, newest first; later syncs take every PR
// updated since
const FIRST_SYNC_PRS = 30
const BODY_CHARS = 8000
const MAX_FILES = 300
const MAX_PR_PAGES = 5
const FILE_FETCH_CONCURRENCY = 4

async function mapLimit<T, R>(list: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(list.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const index = next++
      results[index] = await fn(list[index]!)
    }
  }))
  return results
}

interface GitHubPull {
  number: number
  title: string
  body: string | null
  state: 'open' | 'closed'
  draft?: boolean
  html_url: string
  user: { login: string } | null
  head: { ref: string }
  base: { ref: string }
  labels?: { name: string }[]
  created_at: string
  updated_at: string
  merged_at: string | null
  closed_at: string | null
}

// Each pull request, open, merged or closed, with the files it changes
const githubPrs: SourceKind = {
  async sync({ repository, cursor, github }) {
    const since = typeof cursor?.updatedAt === 'string' ? cursor.updatedAt : null
    const pulls: GitHubPull[] = []
    const perPage = since ? 100 : FIRST_SYNC_PRS
    const maxPages = since ? MAX_PR_PAGES : 1
    for (let page = 1; page <= maxPages; page++) {
      const query = `repos/${repository}/pulls?state=all&sort=updated&direction=desc&per_page=${perPage}${page > 1 ? `&page=${page}` : ''}`
      const batch = await github.read(query) as GitHubPull[]
      pulls.push(...batch)
      // Stop once we pass `since` or reach the last page (use `>=` so PRs updated within the same second aren't dropped)
      if (batch.length < perPage || (since && batch.at(-1)!.updated_at < since)) break
    }
    const changed = pulls.filter(pull => !since || pull.updated_at >= since)
    const staged = await mapLimit(changed, FILE_FETCH_CONCURRENCY, async (pull): Promise<StagedInput> => {
      // One PR whose files can't be listed is staged without them, not the whole sync failed
      const files = await github.read(`repos/${repository}/pulls/${pull.number}/files?per_page=100`).catch(() => []) as { filename: string, status: string }[]
      const state = pull.merged_at ? 'merged' : pull.state
      return {
        externalId: `pr#${pull.number}`,
        kind: 'pull_request',
        title: `#${pull.number} ${pull.title}`,
        url: pull.html_url,
        state,
        payload: {
          number: pull.number, title: pull.title, body: pull.body ? clip(pull.body, BODY_CHARS) : '', state, draft: pull.draft ?? false,
          author: pull.user?.login ?? null, head: pull.head.ref, base: pull.base.ref, labels: (pull.labels ?? []).map(label => label.name),
          createdAt: pull.created_at, mergedAt: pull.merged_at, closedAt: pull.closed_at,
          files: files.slice(0, MAX_FILES).map(file => `${file.status} ${file.filename}`)
        }
      }
    })
    const newest = pulls.reduce<string | null>((latest, pull) => !latest || pull.updated_at > latest ? pull.updated_at : latest, since)
    return { items: staged, cursor: { updatedAt: newest } }
  }
}

interface GitHubCommit { sha: string, html_url: string, commit: { message: string, author: { name: string, date: string } | null } }

// The default branch moving: a survey of the repository the first time, then
// what changed between the heads
const code: SourceKind = {
  async sync({ repository, branch, cursor, github }) {
    const head = await github.read(`repos/${repository}/commits/${encodeURIComponent(branch)}`) as GitHubCommit
    const previous = typeof cursor?.sha === 'string' ? cursor.sha : null
    if (previous === head.sha) return { items: [], cursor: { sha: head.sha } }
    if (!previous) {
      return {
        cursor: { sha: head.sha },
        items: [{ externalId: `code@${head.sha}`, kind: 'code_snapshot', title: `${branch} at ${head.sha.slice(0, 7)}: survey the repository`, url: head.html_url, state: null, payload: { sha: head.sha, branch, message: head.commit.message.split('\n')[0] } }]
      }
    }
    let compare: { html_url: string, commits: GitHubCommit[], files?: { filename: string, status: string, additions: number, deletions: number }[] }
    try {
      compare = await github.read(`repos/${repository}/compare/${previous}...${head.sha}`) as typeof compare
    } catch (error) {
      // Force-push or history rewrite dropped `previous`: fall back to a fresh snapshot
      if (error instanceof Error && /\b404\b/.test(error.message)) {
        return {
          cursor: { sha: head.sha },
          items: [{ externalId: `code@${head.sha}`, kind: 'code_snapshot', title: `${branch} at ${head.sha.slice(0, 7)}: survey the repository`, url: head.html_url, state: null, payload: { sha: head.sha, branch, message: head.commit.message.split('\n')[0] } }]
        }
      }
      throw error
    }
    return {
      cursor: { sha: head.sha },
      items: [{
        externalId: `code@${previous}..${head.sha}`,
        kind: 'code_change',
        title: `${branch}: ${compare.commits.length} commit${compare.commits.length === 1 ? '' : 's'} to ${head.sha.slice(0, 7)}`,
        url: compare.html_url,
        state: null,
        payload: {
          from: previous, to: head.sha, branch,
          commits: compare.commits.slice(-100).map(commit => ({ sha: commit.sha.slice(0, 7), message: commit.commit.message.split('\n')[0], author: commit.commit.author?.name ?? null })),
          files: (compare.files ?? []).slice(0, MAX_FILES).map(file => `${file.status} ${file.filename} (+${file.additions} -${file.deletions})`)
        }
      }]
    }
  }
}

export const SOURCE_KINDS: Record<string, SourceKind> = { github_prs: githubPrs, code }

const hash = (payload: unknown) => createHash('sha256').update(JSON.stringify(payload)).digest('hex')

export class Sources {
  #db: Database
  #now: () => Date

  constructor(db: Database, now: () => Date = () => new Date()) {
    this.#db = db
    this.#now = now
  }

  // A repository: its PRs and its code, on its default branch
  async add(repository: string, github: GitHubReader): Promise<LibrarySource[]> {
    const repo = await github.read(`repos/${repository}`).catch((error: unknown) => {
      throw new LibraryError(`Could not read ${repository} on GitHub: ${error instanceof Error ? error.message : String(error)}`)
    }) as { full_name: string, default_branch: string }
    const project = (await this.#projectRepositories()).get(repo.full_name.toLowerCase())
    await this.#ensure(repo.full_name, project?.branch ?? repo.default_branch, true)
    return this.list()
  }

  // One read on an idle sweep. GitHub names are case-insensitive. If two
  // Factory projects refer to the same repository, the oldest chooses the branch.
  async #projectRepositories() {
    const factory = alias(schema.projects, 'factory_project')
    const rows = await this.#db.select({
      repository: factory.repository, branch: factory.defaultBranch,
      removed: projects.sourcesRemoved, upToDate: sql<boolean>`bool_and(${sources.branch} is not distinct from ${factory.defaultBranch})`
    }).from(factory)
      .leftJoin(projects, sql`lower(${projects.repository}) = lower(${factory.repository})`)
      .leftJoin(sources, eq(sources.repository, projects.repository))
      .groupBy(factory.id, projects.sourcesRemoved)
      .orderBy(asc(factory.createdAt), asc(factory.id))
    const repositories = new Map<string, typeof rows[number]>()
    for (const row of rows) {
      const name = row.repository?.toLowerCase()
      if (name && !repositories.has(name)) repositories.set(name, row)
    }
    return repositories
  }

  async reconcile(): Promise<boolean> {
    let changed = false
    for (const row of (await this.#projectRepositories()).values()) {
      if (row.removed || row.upToDate) continue
      await this.#ensure(row.repository, row.branch, false)
      changed = true
    }
    return changed
  }

  async #ensure(repository: string, branch: string, manual: boolean): Promise<void> {
    await this.#db.transaction(async (tx) => {
      // Lock the project before changing sources, including when a sweep
      // saw missing sources just before a person removed them.
      const project = await this.#project(tx, repository)
      if (project.sourcesRemoved && !manual) return
      if (project.sourcesRemoved) await tx.update(projects).set({ sourcesRemoved: false }).where(eq(projects.key, project.key))
      const repo = project.repository
      await tx.insert(sources).values(Object.keys(SOURCE_KINDS).map(kind => ({ kind, repository: repo, branch }))).onConflictDoNothing()
      if (!manual || project.sourcesRemoved) {
        await tx.update(sources).set({ branch, cursor: null, lastSyncedAt: null, lastError: null })
          .where(and(eq(sources.repository, repo), ne(sources.branch, branch)))
      }
    })
  }

  // The repository's project: keyed by its name (corral), or owner-name when
  // another repository has the name already
  async #project(tx: Executor, repository: string) {
    const find = async () => (await tx.select().from(projects)
      .where(sql`lower(${projects.repository}) = ${repository.toLowerCase()}`).for('update'))[0]
    const existing = await find()
    if (existing) return existing
    const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
    const name = repository.split('/')[1]!
    const base = slug(name)
    const fallback = slug(repository.replace('/', '-'))
    for (const candidate of [base, fallback, `${fallback}-${hash(repository).slice(0, 6)}`]) {
      const inserted = await tx.insert(projects).values({ key: candidate, repository, name }).onConflictDoNothing().returning()
      if (inserted[0]) return inserted[0]
      const now = await find()
      if (now) return now
    }
    throw new LibraryError(`Could not assign a project key for ${repository}`)
  }

  // The project a repository's pages are filed under
  async projectOf(repository: string): Promise<string | null> {
    const [row] = await this.#db.select({ key: projects.key }).from(projects).where(eq(projects.repository, repository))
    return row?.key ?? null
  }

  async projectsOf(repositories: string[]): Promise<Map<string, string | null>> {
    if (!repositories.length) return new Map()
    const rows = await this.#db.select({ repository: projects.repository, key: projects.key }).from(projects).where(inArray(projects.repository, repositories))
    return new Map(rows.map(row => [row.repository, row.key]))
  }

  async remove(id: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [source] = await tx.select({ repository: sources.repository }).from(sources).where(eq(sources.id, id))
      if (!source) throw new LibraryError('No such source')
      await tx.update(projects).set({ sourcesRemoved: true }).where(eq(projects.repository, source.repository))
      await tx.delete(sources).where(eq(sources.id, id))
    })
  }

  async list(): Promise<LibrarySource[]> {
    const [rows, counts] = await Promise.all([
      this.#db.select().from(sources).orderBy(asc(sources.repository), asc(sources.kind)),
      this.#db.select({ sourceId: items.sourceId, status: items.status, n: count() }).from(items).groupBy(items.sourceId, items.status)
    ])
    const countMap = new Map(counts.map(c => [`${c.sourceId}:${c.status}`, c.n]))
    return rows.map(row => ({
      id: row.id, kind: row.kind, repository: row.repository, branch: row.branch,
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null, lastError: row.lastError,
      items: {
        pending: countMap.get(`${row.id}:pending`) ?? 0,
        absorbed: countMap.get(`${row.id}:absorbed`) ?? 0,
        discarded: countMap.get(`${row.id}:discarded`) ?? 0
      }
    }))
  }

  // Every source, one after another; a source that fails keeps its error
  // and the rest go on
  async syncAll(github: GitHubReader): Promise<void> {
    for (const source of await this.#db.select().from(sources)) {
      const kind = SOURCE_KINDS[source.kind]
      if (!kind) continue
      const current = and(eq(sources.id, source.id), eq(sources.branch, source.branch))
      try {
        const result = await kind.sync({ repository: source.repository, branch: source.branch, cursor: source.cursor, github })
        // A sweep may have switched branches while GitHub was reading.
        // Commit the cursor and its items together only for the branch read.
        await this.#db.transaction(async (tx) => {
          const [updated] = await tx.update(sources).set({ cursor: result.cursor, lastSyncedAt: this.#now(), lastError: null })
            .where(current).returning({ id: sources.id })
          if (updated) await this.#stage(tx, source.id, result.items)
        })
      } catch (error) {
        await this.#db.update(sources).set({ lastError: error instanceof Error ? error.message : String(error) }).where(current)
      }
    }
  }

  // Idempotent: an item already staged with the same content stays as it is;
  // one whose content changed goes back to pending
  async #stage(tx: Executor, sourceId: string, inputs: StagedInput[]): Promise<number> {
    if (!inputs.length) return 0
    const existingRows = await tx.select({ id: items.id, externalId: items.externalId, contentHash: items.contentHash })
      .from(items).where(and(eq(items.sourceId, sourceId), inArray(items.externalId, inputs.map(i => i.externalId))))
    const existingByExt = new Map(existingRows.map(row => [row.externalId, row]))
    const now = this.#now()
    const toInsert: (typeof items.$inferInsert)[] = []
    let staged = 0
    for (const input of inputs) {
      const contentHash = hash(input.payload)
      const existing = existingByExt.get(input.externalId)
      if (existing?.contentHash === contentHash) continue
      const fields = { kind: input.kind, title: input.title, url: input.url, state: input.state, payload: input.payload, contentHash, status: 'pending' as const, note: null, stagedAt: now, processedAt: null }
      if (existing) await tx.update(items).set(fields).where(eq(items.id, existing.id))
      else toInsert.push({ sourceId, externalId: input.externalId, ...fields })
      staged++
    }
    if (toInsert.length) await tx.insert(items).values(toInsert)
    return staged
  }

  // Pending items, oldest first, from one repository when given
  async pending(limit: number, repository?: string): Promise<(typeof items.$inferSelect & { sourceKind: string, repository: string, branch: string })[]> {
    const rows = await this.#db.select({ item: items, sourceKind: sources.kind, repository: sources.repository, branch: sources.branch }).from(items)
      .innerJoin(sources, eq(sources.id, items.sourceId))
      .where(and(eq(items.status, 'pending'), repository ? eq(sources.repository, repository) : undefined))
      .orderBy(asc(items.stagedAt)).limit(limit)
    return rows.map(row => ({ ...row.item, sourceKind: row.sourceKind, repository: row.repository, branch: row.branch }))
  }

  async pendingCount(repository?: string): Promise<number> {
    const [row] = await this.#db.select({ n: count() }).from(items).innerJoin(sources, eq(sources.id, items.sourceId))
      .where(and(eq(items.status, 'pending'), repository ? eq(sources.repository, repository) : undefined))
    return row?.n ?? 0
  }

  async mark(ids: string[], status: 'absorbed' | 'discarded', note: string | null): Promise<number> {
    if (!ids.length) return 0
    const marked = await this.#db.update(items).set({ status, note, processedAt: this.#now() }).where(and(inArray(items.id, ids), eq(items.status, 'pending'))).returning({ id: items.id })
    return marked.length
  }

  async items(status: LibraryStagedItem['status'] | undefined, limit: number): Promise<LibraryStagedItem[]> {
    const rows = await this.#db.select({ item: items, sourceKind: sources.kind, repository: sources.repository }).from(items)
      .innerJoin(sources, eq(sources.id, items.sourceId))
      .where(status ? eq(items.status, status) : undefined)
      .orderBy(desc(items.stagedAt)).limit(limit)
    return rows.map(({ item, sourceKind, repository }) => ({
      id: item.id, kind: item.kind, title: item.title, url: item.url, state: item.state, sourceKind, repository,
      status: item.status, note: item.note, stagedAt: item.stagedAt.toISOString(), processedAt: item.processedAt?.toISOString() ?? null
    }))
  }
}
