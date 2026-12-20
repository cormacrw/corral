import { LIBRARY_SECTION_STATUSES, type LibraryDashboard, type LibraryDashboardWindow, type LibrarySectionStatus } from '@corral/contracts'
import { schema, type Database } from '@corral/db'
import { and, count, desc, eq, gte, isNotNull, sql } from 'drizzle-orm'
import { byReaders, foundNothing } from './reads.ts'

const { libraryItems: items, libraryPageRevisions: revisions, libraryPages: pages, libraryProjects: projects, libraryReads: reads, libraryTurns: turns } = schema

const DAY_MS = 86_400_000
const words = (text: string) => text.trim() ? text.trim().split(/\s+/).length : 0
const dayKey = (date: Date) => date.toISOString().slice(0, 10)

// Everything the Library module's dashboard shows, for the last `days` days
export async function libraryDashboard(db: Database, days: LibraryDashboardWindow, now: Date): Promise<LibraryDashboard> {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const since = new Date(today.getTime() - (days - 1) * DAY_MS)
  const before = new Date(since.getTime() - days * DAY_MS)
  const dates = Array.from({ length: days }, (_, i) => dayKey(new Date(since.getTime() + i * DAY_MS)))
  const day = sql<string>`to_char(${reads.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`
  const revisionDay = sql<string>`to_char(${revisions.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`

  const [rows, projectRows, daily, totalsRows, mostRead, empty, changes, staged, turnCountRows] = await Promise.all([
    db.select({ project: pages.project, path: pages.path, title: pages.title, summary: pages.summary, sections: pages.sections }).from(pages),
    db.select({ key: projects.key, name: projects.name }).from(projects),
    db.select({
      day,
      outside: sql<number>`count(*) filter (where ${reads.caller}->>'kind' = 'external')::int`,
      all: count(),
      searches: sql<number>`count(*) filter (where ${reads.tool} = 'library_search')::int`,
      unanswered: sql<number>`count(*) filter (where ${reads.tool} = 'library_search' and ${foundNothing})::int`
    })
      .from(reads).where(and(byReaders, gte(reads.createdAt, since))).groupBy(day),
    db.select({
      total: count(),
      window: sql<number>`count(*) filter (where ${reads.createdAt} >= ${since.toISOString()})::int`,
      previous: sql<number>`count(*) filter (where ${reads.createdAt} >= ${before.toISOString()} and ${reads.createdAt} < ${since.toISOString()})::int`,
      searches: sql<number>`count(*) filter (where ${reads.tool} = 'library_search' and ${reads.createdAt} >= ${since.toISOString()})::int`,
      empty: sql<number>`count(*) filter (where ${reads.tool} = 'library_search' and ${reads.createdAt} >= ${since.toISOString()} and ${foundNothing})::int`
    }).from(reads).where(byReaders),
    db.select({ project: reads.project, path: reads.path, n: count() }).from(reads)
      .where(and(byReaders, gte(reads.createdAt, since), eq(reads.tool, 'library_read'), isNotNull(reads.path)))
      .groupBy(reads.project, reads.path).orderBy(desc(count())).limit(8),
    db.select({ query: reads.query, n: count() }).from(reads)
      .where(and(byReaders, gte(reads.createdAt, since), eq(reads.tool, 'library_search'), foundNothing, isNotNull(reads.query)))
      .groupBy(reads.query).orderBy(desc(count())).limit(10),
    db.select({ day: revisionDay, created: sql<number>`count(*) filter (where ${revisions.change} = 'created')::int`, deleted: sql<number>`count(*) filter (where ${revisions.change} = 'deleted')::int` })
      .from(revisions).where(gte(revisions.createdAt, since)).groupBy(revisionDay),
    db.select({ status: items.status, n: count() }).from(items).groupBy(items.status),
    db.select({ n: count() }).from(turns)
  ])

  const names = new Map(projectRows.map(row => [row.key, row.name]))
  const statuses = Object.fromEntries(LIBRARY_SECTION_STATUSES.map(status => [status, 0])) as Record<LibrarySectionStatus, number>
  const byProject = new Map<string | null, { pages: number, words: number }>()
  let totalWords = 0
  let bytes = 0
  let sections = 0
  for (const row of rows) {
    const text = [row.title, row.summary, ...row.sections.flatMap(s => [s.heading, s.body])].join('\n')
    const n = words(text)
    totalWords += n
    bytes += Buffer.byteLength(text)
    sections += row.sections.length
    for (const section of row.sections) statuses[section.status] += 1
    const entry = byProject.get(row.project) ?? { pages: 0, words: 0 }
    byProject.set(row.project, { pages: entry.pages + 1, words: entry.words + n })
  }

  const dailyByDate = new Map(daily.map(d => [d.day, d]))
  const changesByDate = new Map(changes.map(c => [c.day, c]))
  const stagedByStatus = new Map(staged.map(s => [s.status, s.n]))
  const [totals] = totalsRows
  const [turnCount] = turnCountRows

  // Growth: pages created and deleted each day, counted back from today
  const growth: LibraryDashboard['growth'] = []
  let pagesOn = rows.length
  for (const date of [...dates].reverse()) {
    growth.unshift({ date, pages: pagesOn })
    const change = changesByDate.get(date)
    pagesOn = Math.max(0, pagesOn - (Number(change?.created ?? 0) - Number(change?.deleted ?? 0)))
  }

  const titles = new Map(rows.map(row => [`${row.project ?? ''}:${row.path}`, row.title]))

  return {
    days,
    pages: rows.length,
    sections,
    words: totalWords,
    bytes,
    statuses,
    projects: [...byProject].map(([project, entry]) => ({ project, name: project ? names.get(project) ?? project : 'Top level', ...entry })).sort((a, b) => b.words - a.words),
    reads: {
      total: Number(totals?.total ?? 0),
      window: Number(totals?.window ?? 0),
      previous: Number(totals?.previous ?? 0),
      searches: Number(totals?.searches ?? 0),
      emptySearches: Number(totals?.empty ?? 0),
      byDay: dates.map((date) => {
        const row = dailyByDate.get(date)
        const outside = Number(row?.outside ?? 0)
        return { date, inCorral: Number(row?.all ?? 0) - outside, outside }
      }),
      searchesByDay: dates.map((date) => {
        const row = dailyByDate.get(date)
        const unanswered = Number(row?.unanswered ?? 0)
        return { date, answered: Number(row?.searches ?? 0) - unanswered, unanswered }
      })
    },
    mostRead: mostRead.map(row => ({ project: row.project, path: row.path!, title: titles.get(`${row.project ?? ''}:${row.path}`) ?? null, reads: row.n })),
    searchesThatFoundNothing: empty.map(row => ({ query: row.query!, times: row.n })),
    growth,
    staged: {
      pending: stagedByStatus.get('pending') ?? 0,
      absorbed: stagedByStatus.get('absorbed') ?? 0,
      discarded: stagedByStatus.get('discarded') ?? 0
    },
    librarianTurns: turnCount?.n ?? 0
  }
}
