import type { CatalogManifest, DesignCatalogBuild, DesignDeclaration, DesignJobResult, DesignMessage, DesignTurn, DesignVersion } from '@corral/contracts'
import { sql } from 'drizzle-orm'
import { check, foreignKey, index, integer, jsonb, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, updatedAt } from './columns.ts'
import { design } from './schemas.ts'

// Design (D41). A missing declaration means not_set_up. Keep the last
// discovered branch head even while a build of an earlier commit runs.
export const designProjects = design.table('projects', {
  key: text().primaryKey(),
  name: text().notNull(),
  repository: text().notNull().unique(),
  defaultBranch: text().notNull(),
  headCommit: text(),
  declaration: jsonb().$type<DesignDeclaration>(),
  updatedAt: updatedAt()
})

// Blobs hold SHA-256 keys into the shared store (D8). Keep the validated
// manifest alongside each bundle so reads needn't unpack the archive.
const bundleColumns = () => ({
  bundleBlob: text(),
  manifest: jsonb().$type<CatalogManifest>()
})

export const designCatalogBuilds = design.table('catalog_builds', {
  id: uuid().primaryKey().defaultRandom(),
  project: text().notNull().references(() => designProjects.key),
  status: text().$type<DesignCatalogBuild['status']>().notNull().default('queued'),
  commit: text().notNull(),
  commitTitle: text().notNull(),
  taskRef: text(),
  runner: text(),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp({ withTimezone: true }),
  error: text(),
  log: text(),
  ...bundleColumns()
}, t => [
  index().on(t.project, t.finishedAt),
  // One running build and at most one (replaceable) successor.
  uniqueIndex('catalog_builds_active').on(t.project, t.status).where(sql`${t.status} in ('queued', 'building')`),
  check('catalog_success_bundle', sql`${t.status} <> 'succeeded' or (${t.bundleBlob} is not null and ${t.manifest} is not null)`)
])

export const designSessions = design.table('sessions', {
  id: uuid().primaryKey().defaultRandom(),
  project: text().notNull().references(() => designProjects.key),
  title: text().notNull(),
  branch: text().notNull().unique(),
  designer: text().notNull(),
  components: jsonb().$type<string[]>().notNull().default([]),
  runner: text(),
  agentSessionId: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt()
}, t => [index().on(t.project, t.updatedAt)])

type TurnResult = Extract<DesignJobResult, { kind: 'session_turn' }>

// Session status follows its active turn. The newest built turn supplies
// the preview even when a later rebuild fails.
export const designTurns = design.table('turns', {
  id: uuid().primaryKey().defaultRandom(),
  sessionId: uuid().notNull().references(() => designSessions.id),
  number: integer().notNull(),
  status: text().$type<DesignTurn['status']>().notNull().default('queued'),
  runner: text(),
  epoch: integer(),
  commit: text(),
  steps: integer().notNull().default(0),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp({ withTimezone: true }),
  build: jsonb().$type<DesignTurn['build']>(),
  touched: jsonb().$type<DesignTurn['touched']>().notNull().default([]),
  transcriptBlob: text(),
  outcome: jsonb().$type<TurnResult['outcome']>(),
  ...bundleColumns()
}, t => [
  unique().on(t.sessionId, t.number),
  unique().on(t.sessionId, t.id),
  uniqueIndex('design_active_turn').on(t.sessionId).where(sql`${t.status} in ('queued', 'running', 'rebuilding')`),
  check('design_turn_number', sql`${t.number} > 0`),
  check('design_preview_bundle', sql`${t.status} <> 'built' or (${t.bundleBlob} is not null and ${t.manifest} is not null and ${t.commit} is not null)`)
])

export const designMessages = design.table('messages', {
  id: uuid().primaryKey().defaultRandom(),
  sessionId: uuid().notNull().references(() => designSessions.id),
  turnId: uuid(),
  role: text().$type<DesignMessage['role']>().notNull(),
  kind: text().$type<DesignMessage['kind']>().notNull().default('message'),
  text: text().notNull(),
  createdAt: createdAt()
}, t => [
  index().on(t.sessionId, t.createdAt),
  foreignKey({ columns: [t.sessionId, t.turnId], foreignColumns: [designTurns.sessionId, designTurns.id] })
])

// Clear the holder on release, keeping the epoch to fence the next grant.
export const designSessionLeases = design.table('session_leases', {
  sessionId: uuid().primaryKey().references(() => designSessions.id),
  epoch: integer().notNull().default(0),
  turnId: uuid(),
  runner: text(),
  expiresAt: timestamp({ withTimezone: true })
}, t => [
  foreignKey({ columns: [t.sessionId, t.turnId], foreignColumns: [designTurns.sessionId, designTurns.id] }),
  check('design_lease_holder', sql`(${t.turnId} is null and ${t.runner} is null and ${t.expiresAt} is null)
    or (${t.turnId} is not null and ${t.runner} is not null and ${t.expiresAt} is not null and ${t.epoch} > 0)`)
])

// Frozen artifacts survive later turns and branch changes.
export const designSessionVersions = design.table('versions', {
  id: uuid().primaryKey().defaultRandom(),
  sessionId: uuid().notNull().references(() => designSessions.id),
  number: integer().notNull(),
  branch: text().notNull(),
  commit: text().notNull(),
  note: text().notNull(),
  bundleBlob: text().notNull(),
  specBlob: text().notNull(),
  covers: jsonb().$type<DesignVersion['covers']>().notNull(),
  screenshots: jsonb().$type<{ componentId: string, storyId: string, blob: string, fileName: string, contentType: string }[]>().notNull(),
  planSessionId: uuid().notNull().unique(),
  sentAt: timestamp({ withTimezone: true }).notNull().defaultNow()
}, t => [
  unique().on(t.sessionId, t.number),
  check('design_version_number', sql`${t.number} > 0`)
])

// The build tasks Factory pinned to a version, as it last said (D41): for
// the session's sent strip and the origin of a component they merged.
export const designVersionTasks = design.table('version_tasks', {
  versionId: uuid().notNull().references(() => designSessionVersions.id),
  ref: text().notNull(),
  title: text().notNull(),
  status: text().notNull(),
  updatedAt: updatedAt()
}, t => [
  primaryKey({ columns: [t.versionId, t.ref] }),
  index().on(t.ref)
])
