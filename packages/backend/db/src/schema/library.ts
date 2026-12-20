import { boolean, index, integer, jsonb, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt } from './columns.ts'
import { library } from './schemas.ts'

// Library, the living documentation store (D38, docs/library.md). Only the
// Library server writes these.

// What a page says, a section at a time, each with how sure it is
export type LibrarySectionStatus = 'established' | 'in_progress' | 'proposed' | 'superseded'
export interface LibrarySection {
  heading: string
  // Markdown
  body: string
  status: LibrarySectionStatus
  // The staged items it came from
  sources: string[]
}

// A project's documentation: one per repository the Library reads, with a
// short key its pages are filed under (corral). Pages with no project are
// the Library's top level, for what spans projects.
export const libraryProjects = library.table('projects', {
  key: text().primaryKey(),
  repository: text().notNull().unique(),
  name: text().notNull(),
  sourcesRemoved: boolean().notNull().default(false),
  createdAt: createdAt()
})

// One kind of information from one repository: its pull requests, or its code
export const librarySources = library.table('sources', {
  id: uuid().primaryKey().defaultRandom(),
  kind: text().notNull(),
  // owner/name on GitHub
  repository: text().notNull(),
  branch: text().notNull(),
  // Where the last sync got to, the kind's own shape
  cursor: jsonb().$type<Record<string, unknown>>(),
  lastSyncedAt: timestamp({ withTimezone: true }),
  lastError: text(),
  createdAt: createdAt()
}, t => [uniqueIndex().on(t.kind, t.repository)])

// Staging: raw items from the sources, waiting for the librarian. A changed
// item goes back to pending.
export const libraryItems = library.table('items', {
  id: uuid().primaryKey().defaultRandom(),
  sourceId: uuid().notNull().references(() => librarySources.id, { onDelete: 'cascade' }),
  externalId: text().notNull(),
  kind: text().notNull(),
  title: text().notNull(),
  url: text(),
  // A pull request's open, merged or closed
  state: text(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
  contentHash: text().notNull(),
  status: text().$type<'pending' | 'absorbed' | 'discarded'>().notNull().default('pending'),
  note: text(),
  stagedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp({ withTimezone: true })
}, t => [uniqueIndex().on(t.sourceId, t.externalId), index().on(t.status, t.stagedAt)])

// The current version of each page
export const libraryPages = library.table('pages', {
  id: uuid().primaryKey().defaultRandom(),
  // Null: a top-level page, across projects
  project: text().references(() => libraryProjects.key, { onUpdate: 'cascade' }),
  path: text().notNull(),
  title: text().notNull(),
  summary: text().notNull(),
  sections: jsonb().$type<LibrarySection[]>().notNull(),
  revision: integer().notNull().default(1),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow()
}, t => [unique().on(t.project, t.path).nullsNotDistinct()])

// Every write, move and delete of a page, with the turn that made it and why
export const libraryPageRevisions = library.table('page_revisions', {
  id: uuid().primaryKey().defaultRandom(),
  pageId: uuid().references(() => libraryPages.id, { onDelete: 'set null' }),
  project: text(),
  path: text().notNull(),
  revision: integer().notNull(),
  title: text().notNull(),
  summary: text().notNull(),
  sections: jsonb().$type<LibrarySection[]>().notNull(),
  // written, moved or deleted
  change: text().notNull(),
  reason: text().notNull(),
  turnId: uuid(),
  createdAt: createdAt()
}, t => [index().on(t.pageId, t.revision)])

// Every read through the library's tools, with who read and what they got:
// the librarian reads this to see how it's used
export const libraryReads = library.table('reads', {
  id: uuid().primaryKey().defaultRandom(),
  // AppToolContext's caller (D37)
  caller: jsonb().$type<Record<string, unknown>>().notNull(),
  // Ties a search to the reads that followed it: a run, or an MCP session
  session: text().notNull(),
  tool: text().notNull(),
  query: text(),
  project: text(),
  path: text(),
  results: jsonb().$type<{ project?: string | null, path: string, rank: number }[]>().notNull(),
  ok: boolean().notNull(),
  helpful: boolean(),
  note: text(),
  ms: integer().notNull(),
  createdAt: createdAt()
}, t => [index().on(t.createdAt), index().on(t.session)])

// The librarian's agent turns, one at a time
export const libraryTurns = library.table('turns', {
  id: uuid().primaryKey().defaultRandom(),
  state: text().$type<'running' | 'ended'>().notNull(),
  runnerId: text().notNull(),
  epoch: integer().notNull(),
  repository: text().notNull(),
  itemCount: integer().notNull(),
  agentSessionId: text(),
  // The agent's last words, or why it ended without any
  summary: text(),
  error: text(),
  exit: jsonb().$type<Record<string, unknown>>(),
  // The transcript, as run events (Library has no blob store)
  events: jsonb().$type<unknown[]>().notNull().default([]),
  startedAt: createdAt(),
  endedAt: timestamp({ withTimezone: true })
}, t => [index().on(t.state)])
