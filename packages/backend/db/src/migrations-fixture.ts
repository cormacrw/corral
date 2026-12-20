import { PGlite } from '@electric-sql/pglite'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'
import { openDatabase, type DatabaseLocation } from './client.ts'
import { SEARCH_PATH } from './schema/schemas.ts'

// What the migrations*.test.ts files share. They're split by migration number
// so no one file holds every from-scratch migration (each test runs the whole
// history at least once), and their halves run on different workers.

// Raw connections see every app's schema, as the apps' own do (D35)
export const SET_PATH = `SET search_path TO ${SEARCH_PATH}`

export const migrationsFolder = join(import.meta.dirname, '..', 'migrations')
// The migration that folds the old delivery table into tasks (D31). Tests of
// earlier migrations read the old tables afterwards, so they stop before it.
const ONE_TASKS_TABLE_MIGRATION = '0075_one_tasks_table'

// Both drivers return `rows` from execute; only this type says so
export type RowsDatabase = ReturnType<typeof drizzle>

interface Journal { entries: { idx: number, tag: string }[] }

// A copy of the migrations folder that stops before `tag`, so a test can
// put rows in the old shape before the migration under test runs
export async function migrationsBefore(tag: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'corral-migrations-'))
  await cp(migrationsFolder, dir, { recursive: true })
  const journalPath = join(dir, 'meta', '_journal.json')
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as Journal
  const stop = journal.entries.findIndex(e => e.tag === tag)
  expect(stop, `migration ${tag} exists`).toBeGreaterThan(0)
  journal.entries = journal.entries.slice(0, stop)
  await writeFile(journalPath, JSON.stringify(journal))
  return dir
}

// A run row without the pm_job column 0071 dropped
export function withoutPmJob(run: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(run).filter(([column]) => column !== 'pm_job'))
}

// The migration that adds tasks.kind and epic_review_rounds
export const TASK_KIND_MIGRATION = '0062_gorgeous_expediter'
// The migration that adds parent tasks
export const PARENT_MIGRATION = '0063_fresh_red_wolf'
// The first of the two that recreate run_state and epic_review_state
export const STATE_TYPES_MIGRATION = '0067_nice_chronomancer'

// Every migration before ONE_TASKS_TABLE_MIGRATION, for the tests of earlier
// ones. Set for the file that calls `migrationFixture`, while its tests run
export let beforeOneTable: string

// Call inside the file's `describe('migrations')`: registers the hooks and
// returns the helpers that clean up after each test
export function migrationFixture() {
  beforeAll(async () => {
    beforeOneTable = await migrationsBefore(ONE_TASKS_TABLE_MIGRATION)
  })
  afterAll(() => rm(beforeOneTable, { recursive: true, force: true }))

  const cleanup: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    for (const fn of cleanup.splice(0)) await fn()
  })

  // A database at `before` holding what `seed` wrote, then opened the way the
  // server opens it at startup. Capture database notices separately from slow-query warnings.
  async function startServerOn(driver: 'pglite' | 'postgres', before: string, seed: (db: RowsDatabase) => Promise<unknown>) {
    let location: DatabaseLocation
    if (driver === 'pglite') {
      const dataDir = await mkdtemp(join(tmpdir(), 'corral-pgdata-'))
      cleanup.push(() => rm(dataDir, { recursive: true, force: true }))
      const client = new PGlite(dataDir)
      await client.exec(SET_PATH)
      const db = drizzle(client, { casing: 'snake_case' })
      await migrate(db, { migrationsFolder: before })
      await seed(db)
      await client.close()
      location = { driver, dataDir }
    } else {
      const { db, migrate, url } = await open(driver)
      await migrate(before)
      await seed(db as unknown as RowsDatabase)
      location = { driver, url: url! }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanup.push(async () => warn.mockRestore())
    const { db, close } = await openDatabase(location)
    cleanup.unshift(close)
    return { db: db as unknown as RowsDatabase, warnings: warn.mock.calls.map(call => String(call[0])).filter(message => message.startsWith('Database warning:')) }
  }

  // An empty database to migrate step by step: PGlite in memory, or a
  // throwaway database on the test Postgres server
  async function open(driver: 'pglite' | 'postgres') {
    if (driver === 'pglite') {
      const client = new PGlite()
      await client.exec(SET_PATH)
      cleanup.push(() => client.close())
      const db = drizzle(client, { casing: 'snake_case' })
      return { db, migrate: (folder: string) => migrate(db, { migrationsFolder: folder }) }
    }
    const adminUrl = process.env.CORRAL_DATABASE_URL!
    const name = `corral_migration_${randomUUID().replaceAll('-', '')}`
    const admin = new pg.Client({ connectionString: adminUrl })
    await admin.connect()
    await admin.query(`create database ${name}`)
    cleanup.push(async () => {
      await admin.query(`drop database if exists ${name}`)
      await admin.end()
    })
    const url = new URL(adminUrl)
    url.pathname = `/${name}`
    const pool = new pg.Pool({ connectionString: url.href, options: `-c search_path=${SEARCH_PATH.replaceAll(' ', '')}` })
    cleanup.unshift(() => pool.end())
    const db = drizzlePg(pool, { casing: 'snake_case' })
    return { db, url: url.href, migrate: (folder: string) => migratePg(db, { migrationsFolder: folder }) }
  }

  return { cleanup, open, startServerOn }
}
