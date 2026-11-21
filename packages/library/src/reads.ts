import type { ToolCallRecord, ToolCaller } from '@corral/app-tools'
import type { LibraryRead } from '@corral/contracts'
import { schema, type Database } from '@corral/db'
import { and, count, desc, eq, gte, isNull, notExists, sql } from 'drizzle-orm'

const { libraryPages: pages, libraryReads: reads } = schema

// Every read through the library's tools, with who read and what they got
// (D38): the librarian learns from it how the pages are used

// The tools whose calls are reads
export const READ_TOOLS = new Set(['library_search', 'library_read', 'library_list', 'library_feedback'])

export const LIBRARIAN_APP = 'library'

// Ties a search to the reads after it: one run, or one MCP session
function sessionOf(caller: ToolCaller): string {
  return caller.kind === 'run' ? `run:${caller.app}:${caller.runId}` : `mcp:${caller.sessionId}`
}

function readerOf(caller: Record<string, unknown>): string {
  if (caller.kind === 'run') return caller.app === LIBRARIAN_APP ? 'Librarian' : `${String(caller.app)} ${String(caller.role)}`
  return `${String(caller.tokenName)}${caller.client ? ` (${String(caller.client)})` : ''}`
}

export class Reads {
  #db: Database

  constructor(db: Database) {
    this.#db = db
  }

  async record(call: ToolCallRecord): Promise<void> {
    if (!READ_TOOLS.has(call.tool)) return
    const input = (call.input ?? {}) as { query?: unknown, project?: unknown, path?: unknown, prefix?: unknown, helpful?: unknown, note?: unknown }
    type Found = { project: string | null, path: string, rank?: number }
    const result = call.outcome.ok === true ? call.outcome.result as { hits?: Found[], pages?: Found[], topLevelPages?: Found[], project?: string | null, path?: string } | null : null
    const results = result?.hits?.map(hit => ({ project: hit.project, path: hit.path, rank: hit.rank ?? 0 }))
      ?? (result?.pages ?? result?.topLevelPages)?.map(page => ({ project: page.project, path: page.path, rank: 0 }))
      ?? (result?.path ? [{ project: result.project ?? null, path: result.path, rank: 0 }] : [])
    await this.#db.insert(reads).values({
      caller: call.context.caller as unknown as Record<string, unknown>,
      session: sessionOf(call.context.caller),
      tool: call.tool,
      query: typeof input.query === 'string' ? input.query : typeof input.prefix === 'string' ? input.prefix : null,
      project: typeof input.project === 'string' ? input.project : null,
      path: typeof input.path === 'string' ? input.path : null,
      results,
      ok: call.outcome.ok === true,
      helpful: typeof input.helpful === 'boolean' ? input.helpful : null,
      note: typeof input.note === 'string' ? input.note : null,
      ms: call.ms
    })
  }

  async list(limit: number): Promise<LibraryRead[]> {
    const rows = await this.#db.select().from(reads).orderBy(desc(reads.createdAt)).limit(limit)
    return rows.map(row => ({
      id: row.id, reader: readerOf(row.caller), tool: row.tool, query: row.query, path: row.path, results: row.results,
      ok: row.ok, helpful: row.helpful, note: row.note, createdAt: row.createdAt.toISOString()
    }))
  }

  // What readers other than the librarian looked for, over the last days:
  // searches that found nothing, the most read pages, pages never read, and
  // what readers said
  async insights(days: number, since: Date): Promise<unknown> {
    const after = gte(reads.createdAt, since)
    const notLibrarian = sql`coalesce(${reads.caller}->>'app', '') <> ${LIBRARIAN_APP}`
    const empty = await this.#db.select({ query: reads.query, n: count() }).from(reads)
      // Only loose matches (rank 0) count as finding nothing: full text missed
      .where(and(after, notLibrarian, eq(reads.tool, 'library_search'), sql`coalesce((select max((r->>'rank')::float) from jsonb_array_elements(${reads.results}) r), 0) = 0`))
      .groupBy(reads.query).orderBy(desc(count())).limit(20)
    const searches = await this.#db.select({ query: reads.query, n: count() }).from(reads)
      .where(and(after, notLibrarian, eq(reads.tool, 'library_search'))).groupBy(reads.query).orderBy(desc(count())).limit(20)
    const read = await this.#db.select({ project: reads.project, path: reads.path, n: count() }).from(reads)
      .where(and(after, notLibrarian, eq(reads.tool, 'library_read'))).groupBy(reads.project, reads.path).orderBy(desc(count())).limit(20)
    const unread = await this.#db.select({ project: pages.project, path: pages.path }).from(pages)
      .where(notExists(this.#db.select({ one: sql`1` }).from(reads).where(and(after, notLibrarian, eq(reads.path, pages.path), sql`${reads.project} is not distinct from ${pages.project}`)))).limit(50)
    const feedback = await this.#db.select({ path: reads.path, query: reads.query, helpful: reads.helpful, note: reads.note, at: reads.createdAt }).from(reads)
      .where(and(after, notLibrarian, eq(reads.tool, 'library_feedback'))).orderBy(desc(reads.createdAt)).limit(30)
    const [total] = await this.#db.select({ n: count() }).from(reads).where(and(after, notLibrarian, isNull(reads.helpful)))
    return {
      days,
      reads: total?.n ?? 0,
      searchesThatFoundNothing: empty.map(row => ({ query: row.query, times: row.n })),
      topSearches: searches.map(row => ({ query: row.query, times: row.n })),
      mostRead: read.map(row => ({ project: row.project, path: row.path, times: row.n })),
      neverRead: unread.map(row => ({ project: row.project, path: row.path })),
      feedback: feedback.map(row => ({ ...row, at: row.at.toISOString() }))
    }
  }
}
