import { LIBRARY_SECTION_STATUSES, type LibraryItemRef, type LibraryPage, type LibraryPageSummary, type LibraryProject, type LibrarySearchHit, type LibrarySectionStatus, type LibrarySectionView } from '@corral/contracts'
import { schema, type Database, type LibrarySection } from '@corral/db'
import { and, asc, desc, eq, ilike, inArray, isNull, like, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'

const { libraryItems: items, libraryPageRevisions: revisions, libraryPages: pages, libraryProjects: projects } = schema

// The pages the librarian keeps (D38): most belong to a project, a few to
// the top level, across projects. Written whole, every change a revision,
// found by Postgres full-text search.

export class LibraryError extends Error {}

// A path is lowercase words joined by hyphens, in folders: architecture/runner-network
export const PAGE_PATH = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/
export const PROJECT_KEY = /^[a-z0-9][a-z0-9-]*$/

// Where a page lives: a project's key, or null for the top level
export type Project = string | null

export const sectionInput = z.object({
  heading: z.string().trim().min(1).max(200),
  body: z.string().max(40_000).describe('Markdown'),
  status: z.enum(LIBRARY_SECTION_STATUSES).describe('established: what the default branch does. in_progress: open PRs, not merged yet. proposed: planned, not started. superseded: no longer true'),
  sources: z.array(z.string()).default([]).describe('Ids of the staged items this section came from')
})

export const writePageInput = z.object({
  path: z.string().regex(PAGE_PATH, 'lowercase words and hyphens in folders, e.g. architecture/runner-network').describe('Where the page lives in its project\'s tree: folders to any depth, e.g. architecture/runner/worktrees. A page at a folder\'s own path (architecture) introduces what\'s under it.'),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(1000).describe('One or two sentences: what the page covers, for search results and lists'),
  sections: z.array(sectionInput).min(1).max(60),
  reason: z.string().trim().min(1).max(500).describe('Why this change, for the page\'s history')
})
export type WritePageInput = z.infer<typeof writePageInput>

function statuses(sections: LibrarySection[]): LibraryPageSummary['statuses'] {
  const counts: Partial<Record<LibrarySectionStatus, number>> = {}
  for (const section of sections) counts[section.status] = (counts[section.status] ?? 0) + 1
  return counts
}

function summaryOf(row: typeof pages.$inferSelect): LibraryPageSummary {
  return { project: row.project, path: row.path, title: row.title, summary: row.summary, revision: row.revision, updatedAt: row.updatedAt.toISOString(), statuses: statuses(row.sections) }
}

const inProject = (project: Project): SQL => project === null ? isNull(pages.project) : eq(pages.project, project)
export const pageName = (project: Project, path: string) => project ? `${project}/${path}` : path

// Escapes LIKE/ILIKE metacharacters so user queries can't turn into wildcards
const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&')

// Everything a page says, for full-text search
const document = sql`to_tsvector('english', ${pages.title} || ' ' || coalesce(${pages.project}, '') || ' ' || replace(${pages.path}, '/', ' ') || ' ' || ${pages.summary} || ' ' || coalesce((select string_agg((s->>'heading') || ' ' || (s->>'body'), ' ') from jsonb_array_elements(${pages.sections}) s), ''))`

export class Pages {
  #db: Database
  #now: () => Date

  constructor(db: Database, now: () => Date = () => new Date()) {
    this.#db = db
    this.#now = now
  }

  // Every project, with how much it holds
  async projects(): Promise<LibraryProject[]> {
    const [rows, counts, statusRows] = await Promise.all([
      this.#db.select().from(projects).orderBy(asc(projects.name)),
      this.#db.select({ project: pages.project, n: sql<number>`count(*)::int` }).from(pages).groupBy(pages.project),
      this.#db.execute(sql`select ${pages.project} as project, s->>'status' as status, count(*)::int as n from ${pages}, jsonb_array_elements(${pages.sections}) s where ${pages.project} is not null group by ${pages.project}, s->>'status'`)
    ])
    const pageCount = new Map(counts.map(c => [c.project, Number(c.n)]))
    const byProject = new Map<string, Partial<Record<LibrarySectionStatus, number>>>()
    for (const row of (statusRows as { rows: { project: string, status: LibrarySectionStatus, n: number }[] }).rows) {
      const entry = byProject.get(row.project) ?? {}
      entry[row.status] = Number(row.n)
      byProject.set(row.project, entry)
    }
    return rows.map(row => ({
      key: row.key, name: row.name, repository: row.repository,
      pages: pageCount.get(row.key) ?? 0,
      statuses: byProject.get(row.key) ?? {}
    }))
  }

  async projectExists(key: string): Promise<boolean> {
    const [row] = await this.#db.select({ key: projects.key }).from(projects).where(eq(projects.key, key))
    return !!row
  }

  // Pages in one project, the top level (null), or everywhere (undefined)
  async list(project?: Project, prefix?: string): Promise<LibraryPageSummary[]> {
    const clean = prefix?.replace(/\/+$/, '')
    const prefixFilter = clean ? or(eq(pages.path, clean), like(pages.path, `${escapeLike(clean)}/%`)) : undefined
    const rows = await this.#db.select().from(pages)
      .where(and(project === undefined ? undefined : inProject(project), prefixFilter))
      .orderBy(sql`${pages.project} nulls first`, asc(pages.path))
    return rows.map(summaryOf)
  }

  async get(project: Project, path: string): Promise<LibraryPage | null> {
    const [row] = await this.#db.select().from(pages).where(and(inProject(project), eq(pages.path, path)))
    if (!row) return null
    const ids = [...new Set(row.sections.flatMap(section => section.sources))].filter(id => z.uuid().safeParse(id).success)
    const [named, history] = await Promise.all([
      ids.length ? this.#db.select({ id: items.id, kind: items.kind, title: items.title, url: items.url, state: items.state }).from(items).where(inArray(items.id, ids)) : Promise.resolve([]),
      this.#db.select().from(revisions).where(eq(revisions.pageId, row.id)).orderBy(desc(revisions.revision)).limit(50)
    ])
    return {
      ...summaryOf(row),
      sections: row.sections as LibrarySectionView[],
      items: Object.fromEntries(named.map(item => [item.id, item satisfies LibraryItemRef])),
      revisions: history.map(r => ({ revision: r.revision, change: r.change, reason: r.reason, turnId: r.turnId, createdAt: r.createdAt.toISOString() }))
    }
  }

  // Ranked by Postgres full text, in one project and the top level when
  // given one. A query full text finds nothing for falls back to its words
  // appearing in a title, path or summary, at rank 0.
  async search(query: string, limit = 10, project?: string): Promise<LibrarySearchHit[]> {
    const scope = project ? or(eq(pages.project, project), isNull(pages.project)) : undefined
    const q = sql`websearch_to_tsquery('english', ${query})`
    const scored = this.#db.$with('scored').as(
      this.#db.select({ project: pages.project, path: pages.path, title: pages.title, summary: pages.summary, doc: sql`${document}`.as('doc') })
        .from(pages).where(scope)
    )
    const ranked = await this.#db.with(scored)
      .select({ project: scored.project, path: scored.path, title: scored.title, summary: scored.summary, rank: sql<number>`ts_rank(${scored.doc}, ${q})` })
      .from(scored).where(sql`${scored.doc} @@ ${q}`).orderBy(desc(sql`ts_rank(${scored.doc}, ${q})`)).limit(limit)
    if (ranked.length) return ranked.map(hit => ({ ...hit, rank: Number(Number(hit.rank).toFixed(4)) }))
    const words = query.split(/\s+/).filter(word => word.length > 2).slice(0, 5).map(escapeLike)
    if (!words.length) return []
    const loose = await this.#db.select({ project: pages.project, path: pages.path, title: pages.title, summary: pages.summary }).from(pages)
      .where(and(scope, or(...words.flatMap(word => [ilike(pages.title, `%${word}%`), ilike(pages.path, `%${word}%`), ilike(pages.summary, `%${word}%`)]))))
      .orderBy(asc(pages.path)).limit(limit)
    return loose.map(hit => ({ ...hit, rank: 0 }))
  }

  async write(project: Project, input: WritePageInput, turnId: string | null): Promise<{ project: Project, path: string, revision: number, created: boolean }> {
    if (project !== null && !(await this.projectExists(project))) throw new LibraryError(`No project ${project}. Use one of the Library's projects, or null for the top level.`)
    return this.#db.transaction(async (tx) => {
      const [existing] = await tx.select().from(pages).where(and(inProject(project), eq(pages.path, input.path))).for('update')
      const sections: LibrarySection[] = input.sections.map(s => ({ heading: s.heading, body: s.body, status: s.status, sources: s.sources }))
      const fields = { title: input.title, summary: input.summary, sections }
      const [row] = existing
        ? await tx.update(pages).set({ ...fields, revision: existing.revision + 1, updatedAt: this.#now() }).where(eq(pages.id, existing.id)).returning()
        : await tx.insert(pages).values({ project, path: input.path, ...fields, updatedAt: this.#now() }).returning()
      await tx.insert(revisions).values({ pageId: row!.id, project, path: row!.path, revision: row!.revision, ...fields, change: existing ? 'written' : 'created', reason: input.reason, turnId })
      return { project, path: row!.path, revision: row!.revision, created: !existing }
    })
  }

  // Within a project, between projects, or to and from the top level
  async move(from: { project: Project, path: string }, to: { project: Project, path: string }, reason: string, turnId: string | null): Promise<{ project: Project, path: string }> {
    if (!PAGE_PATH.test(to.path)) throw new LibraryError(`${to.path} isn't a page path: lowercase words and hyphens in folders`)
    if (to.project !== null && !(await this.projectExists(to.project))) throw new LibraryError(`No project ${to.project}`)
    return this.#db.transaction(async (tx) => {
      const [row] = await tx.select().from(pages).where(and(inProject(from.project), eq(pages.path, from.path))).for('update')
      if (!row) throw new LibraryError(`No page at ${pageName(from.project, from.path)}`)
      const [taken] = await tx.select({ id: pages.id }).from(pages).where(and(inProject(to.project), eq(pages.path, to.path)))
      if (taken) throw new LibraryError(`There is already a page at ${pageName(to.project, to.path)}`)
      const [moved] = await tx.update(pages).set({ project: to.project, path: to.path, revision: row.revision + 1, updatedAt: this.#now() }).where(eq(pages.id, row.id)).returning()
      await tx.insert(revisions).values({ pageId: row.id, project: to.project, path: to.path, revision: moved!.revision, title: row.title, summary: row.summary, sections: row.sections, change: 'moved', reason: `${pageName(from.project, from.path)} → ${pageName(to.project, to.path)}: ${reason}`, turnId })
      return to
    })
  }

  async remove(project: Project, path: string, reason: string, turnId: string | null): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [row] = await tx.select().from(pages).where(and(inProject(project), eq(pages.path, path))).for('update')
      if (!row) throw new LibraryError(`No page at ${pageName(project, path)}`)
      await tx.insert(revisions).values({ pageId: null, project, path, revision: row.revision + 1, title: row.title, summary: row.summary, sections: row.sections, change: 'deleted', reason, turnId })
      await tx.delete(pages).where(eq(pages.id, row.id))
    })
  }
}
