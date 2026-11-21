import { LIBRARY_SECTION_STATUSES, type LibraryItemRef, type LibraryPage, type LibraryPageSummary, type LibrarySearchHit, type LibrarySectionStatus, type LibrarySectionView } from '@corral/contracts'
import { schema, type Database, type LibrarySection } from '@corral/db'
import { asc, desc, eq, ilike, inArray, like, or, sql } from 'drizzle-orm'
import { z } from 'zod'

const { libraryItems: items, libraryPageRevisions: revisions, libraryPages: pages } = schema

// The pages the librarian keeps (D38): written whole, every change a
// revision, found by Postgres full-text search

export class LibraryError extends Error {}

// A path is lowercase words joined by hyphens, in folders: architecture/runner-network
export const PAGE_PATH = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/

export const sectionInput = z.object({
  heading: z.string().trim().min(1).max(200),
  body: z.string().max(40_000).describe('Markdown'),
  status: z.enum(LIBRARY_SECTION_STATUSES).describe('established: what the default branch does. in_progress: open PRs, not merged yet. proposed: planned, not started. superseded: no longer true'),
  sources: z.array(z.string()).default([]).describe('Ids of the staged items this section came from')
})

export const writePageInput = z.object({
  path: z.string().regex(PAGE_PATH, 'lowercase words and hyphens in folders, e.g. architecture/runner-network').describe('Where the page lives, e.g. architecture/runner-network'),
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
  return { path: row.path, title: row.title, summary: row.summary, revision: row.revision, updatedAt: row.updatedAt.toISOString(), statuses: statuses(row.sections) }
}

// Everything a page says, for full-text search
const document = sql`to_tsvector('english', ${pages.title} || ' ' || replace(${pages.path}, '/', ' ') || ' ' || ${pages.summary} || ' ' || coalesce((select string_agg((s->>'heading') || ' ' || (s->>'body'), ' ') from jsonb_array_elements(${pages.sections}) s), ''))`

export class Pages {
  #db: Database
  #now: () => Date

  constructor(db: Database, now: () => Date = () => new Date()) {
    this.#db = db
    this.#now = now
  }

  async list(prefix?: string): Promise<LibraryPageSummary[]> {
    const rows = await this.#db.select().from(pages)
      .where(prefix ? like(pages.path, `${prefix.replace(/\/$/, '')}%`) : undefined)
      .orderBy(asc(pages.path))
    return rows.map(summaryOf)
  }

  async get(path: string): Promise<LibraryPage | null> {
    const [row] = await this.#db.select().from(pages).where(eq(pages.path, path))
    if (!row) return null
    const ids = [...new Set(row.sections.flatMap(section => section.sources))].filter(id => z.uuid().safeParse(id).success)
    const named = ids.length ? await this.#db.select({ id: items.id, kind: items.kind, title: items.title, url: items.url, state: items.state }).from(items).where(inArray(items.id, ids)) : []
    const history = await this.#db.select().from(revisions).where(eq(revisions.pageId, row.id)).orderBy(desc(revisions.revision)).limit(50)
    return {
      ...summaryOf(row),
      sections: row.sections as LibrarySectionView[],
      items: Object.fromEntries(named.map(item => [item.id, item satisfies LibraryItemRef])),
      revisions: history.map(r => ({ revision: r.revision, change: r.change, reason: r.reason, turnId: r.turnId, createdAt: r.createdAt.toISOString() }))
    }
  }

  // Ranked by Postgres full text; a query full text finds nothing for falls
  // back to the words appearing in a title, path or summary
  async search(query: string, limit = 10): Promise<LibrarySearchHit[]> {
    const q = sql`websearch_to_tsquery('english', ${query})`
    const ranked = await this.#db.select({ path: pages.path, title: pages.title, summary: pages.summary, rank: sql<number>`ts_rank(${document}, ${q})` })
      .from(pages).where(sql`${document} @@ ${q}`).orderBy(desc(sql`ts_rank(${document}, ${q})`)).limit(limit)
    if (ranked.length) return ranked.map(hit => ({ ...hit, rank: Number(Number(hit.rank).toFixed(4)) }))
    const words = query.split(/\s+/).filter(word => word.length > 2).slice(0, 5)
    if (!words.length) return []
    const loose = await this.#db.select({ path: pages.path, title: pages.title, summary: pages.summary }).from(pages)
      .where(or(...words.flatMap(word => [ilike(pages.title, `%${word}%`), ilike(pages.path, `%${word}%`), ilike(pages.summary, `%${word}%`)])))
      .orderBy(asc(pages.path)).limit(limit)
    return loose.map(hit => ({ ...hit, rank: 0 }))
  }

  async write(input: WritePageInput, turnId: string | null): Promise<{ path: string, revision: number, created: boolean }> {
    return this.#db.transaction(async (tx) => {
      const [existing] = await tx.select().from(pages).where(eq(pages.path, input.path)).for('update')
      const sections: LibrarySection[] = input.sections.map(s => ({ heading: s.heading, body: s.body, status: s.status, sources: s.sources }))
      const fields = { title: input.title, summary: input.summary, sections }
      const [row] = existing
        ? await tx.update(pages).set({ ...fields, revision: existing.revision + 1, updatedAt: this.#now() }).where(eq(pages.id, existing.id)).returning()
        : await tx.insert(pages).values({ path: input.path, ...fields, updatedAt: this.#now() }).returning()
      await tx.insert(revisions).values({ pageId: row!.id, path: row!.path, revision: row!.revision, ...fields, change: existing ? 'written' : 'created', reason: input.reason, turnId })
      return { path: row!.path, revision: row!.revision, created: !existing }
    })
  }

  async move(from: string, to: string, reason: string, turnId: string | null): Promise<{ path: string }> {
    if (!PAGE_PATH.test(to)) throw new LibraryError(`${to} isn't a page path: lowercase words and hyphens in folders`)
    return this.#db.transaction(async (tx) => {
      const [row] = await tx.select().from(pages).where(eq(pages.path, from)).for('update')
      if (!row) throw new LibraryError(`No page at ${from}`)
      const [taken] = await tx.select({ id: pages.id }).from(pages).where(eq(pages.path, to))
      if (taken) throw new LibraryError(`There is already a page at ${to}`)
      const [moved] = await tx.update(pages).set({ path: to, revision: row.revision + 1, updatedAt: this.#now() }).where(eq(pages.id, row.id)).returning()
      await tx.insert(revisions).values({ pageId: row.id, path: to, revision: moved!.revision, title: row.title, summary: row.summary, sections: row.sections, change: 'moved', reason: `${from} → ${to}: ${reason}`, turnId })
      return { path: to }
    })
  }

  async remove(path: string, reason: string, turnId: string | null): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [row] = await tx.select().from(pages).where(eq(pages.path, path)).for('update')
      if (!row) throw new LibraryError(`No page at ${path}`)
      await tx.insert(revisions).values({ pageId: null, path, revision: row.revision + 1, title: row.title, summary: row.summary, sections: row.sections, change: 'deleted', reason, turnId })
      await tx.delete(pages).where(eq(pages.id, row.id))
    })
  }
}
