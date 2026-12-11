import { PGlite } from '@electric-sql/pglite'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres'
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import { attemptAll, operationError } from './failures.ts'
import * as schema from './schema.ts'
import { SEARCH_PATH } from './schema/schemas.ts'
import { DEFAULT_SLOW_QUERY_MS, timedDriver } from './query-timing.ts'

// Postgres when deployed and in CI; PGlite in development and tests (D14)
export type DatabaseLocation =
  | { driver: 'postgres', url: string }
  // `dataDir: null` keeps the database in memory. `loadDataDir` starts it from
  // a dump of a migrated instance (tests only), which is much faster.
  | { driver: 'pglite', dataDir: string | null, loadDataDir?: Blob }

// Both drivers share this type, so nothing above packages/backend/db knows which is in use
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
// Anything queries can run on: the database or an open transaction
export type Executor = Database | Transaction

export interface DatabaseHandle {
  db: Database
  close(): Promise<void>
}

export const migrationsFolder = join(import.meta.dirname, '..', 'migrations')
const casing = 'snake_case'

// Neither driver surfaces a notice nobody listens for, and migrations report
// preserved history with RAISE WARNING, so warnings go to the server's output.
// Lower severities are routine ("schema already exists, skipping").
function reportWarning(notice: { severity?: string | undefined, message?: string | undefined }) {
  if (notice.severity === 'WARNING') console.warn(`Database warning: ${notice.message}`)
}

// PGlite takes its notice listener per call, not per client
function reportPgliteWarnings(client: PGlite) {
  const wrapNotice = <N extends { severity?: string | undefined, message?: string | undefined }>(existing?: (notice: N) => void) =>
    (notice: N) => {
      reportWarning(notice)
      existing?.(notice)
    }
  const execProtocol = client.execProtocol.bind(client)
  client.execProtocol = (message, options) => execProtocol(message, { ...options, onNotice: wrapNotice(options?.onNotice) })
  const execProtocolStream = client.execProtocolStream.bind(client)
  client.execProtocolStream = (message, options) => execProtocolStream(message, { ...options, onNotice: wrapNotice(options?.onNotice) })
}

// Waiting for a free connection, so a stuck pool fails a pass instead of hanging it
const CONNECTION_TIMEOUT_MS = 30_000
// Longer than the 15 s tick, so connections are reused between ticks
const IDLE_TIMEOUT_MS = 60_000
// Waiting for a row lock counts, and a merge holds one across GitHub calls of
// up to 60 s each: the merge and re-reading the PR, plus a little
const STATEMENT_TIMEOUT_MS = 180_000

// An idle connection dropping (a Postgres restart) is emitted on the pool, and
// with no listener that's an uncaught exception. The pool replaces it.
function postgresPool(connectionString: string, limits: pg.PoolConfig = {}): pg.Pool {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS, idleTimeoutMillis: IDLE_TIMEOUT_MS, ...limits })
  pool.on('error', error => console.error('Idle Postgres connection failed', error))
  pool.on('connect', client => client.on('notice', reportWarning))
  return pool
}

// Opens the database and applies any pending migrations. Only apps/factory-svc
// calls this (D8).
export interface OpenOptions {
  // Queries slower than this are logged
  slowQueryMs?: number
}

export async function openDatabase(location: DatabaseLocation, options: OpenOptions = {}): Promise<DatabaseHandle> {
  const slowQueryMs = options.slowQueryMs ?? DEFAULT_SLOW_QUERY_MS
  if (location.driver === 'postgres') {
    // Migrations may take as long as they take, so they run before the limit
    const migrating = postgresPool(location.url, { max: 2, options: SEARCH_PATH_OPTION })
    try {
      // Every app opens the one database (D35) and may start at once: one
      // migrates while the others wait on this lock, then find nothing to do
      await withMigrationLock(migrating, () => migrateNodePg(drizzleNodePg(migrating, { schema, casing }), { migrationsFolder }))
    } catch (error) {
      throw operationError('Migrating the Postgres database', error, await attemptAll([() => migrating.end()]), location.url)
    }
    await migrating.end()
    const pool = postgresPool(location.url, { statement_timeout: STATEMENT_TIMEOUT_MS, options: SEARCH_PATH_OPTION })
    return { db: drizzleNodePg(timedDriver(pool, slowQueryMs), { schema, casing }), close: () => pool.end() }
  }

  // PGlite creates its own folder but not missing parents
  if (location.dataDir !== null) await mkdir(location.dataDir, { recursive: true })
  const client = location.loadDataDir
    ? new PGlite({ ...(location.dataDir !== null && { dataDir: location.dataDir }), loadDataDir: location.loadDataDir })
    : location.dataDir === null ? new PGlite() : new PGlite(location.dataDir)
  reportPgliteWarnings(client)
  const db = drizzlePglite(timedDriver(client, slowQueryMs), { schema, casing })
  try {
    // Unqualified CREATEs in older migrations still land in public: the path
    // skips a schema until 0069 creates it
    await client.exec(`SET search_path TO ${SEARCH_PATH}`)
    await migratePglite(db, { migrationsFolder })
  } catch (error) {
    throw operationError('Migrating the PGlite database', error, await attemptAll([() => client.close()]))
  }
  return { db, close: () => client.close() }
}

const SEARCH_PATH_OPTION = `-c search_path=${SEARCH_PATH.replaceAll(' ', '')}`

// Any fixed number: the lock only has to mean the same to every app
const MIGRATION_LOCK = 4_217_001

async function withMigrationLock<T>(pool: pg.Pool, migrate: () => Promise<T>): Promise<T> {
  // Unreachable: migrating fails the same way, and says so better
  const holder = await pool.connect().catch(() => null)
  if (!holder) return migrate()
  let broken: Error | null = null
  const onError = (error: Error) => {
    broken = error
    console.error('Migration lock Postgres connection failed', error)
  }
  holder.on('error', onError)
  try {
    await holder.query('select pg_advisory_lock($1)', [MIGRATION_LOCK])
    return await migrate()
  } finally {
    holder.off('error', onError)
    if (!broken) await holder.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {})
    holder.release(broken ?? undefined)
  }
}

// CORRAL_DATABASE_URL set means Postgres; unset means PGlite under the
// server's data dir (D14)
export function databaseLocation(databaseUrl: string | undefined, serverDataDir: string): DatabaseLocation {
  return databaseUrl
    ? { driver: 'postgres', url: databaseUrl }
    : { driver: 'pglite', dataDir: join(serverDataDir, 'pgdata') }
}
