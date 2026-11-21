import EmbeddedPostgres from 'embedded-postgres'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import { operationError } from './failures.ts'
import { stop } from './test-setup.ts'

// `pnpm dev`'s Corral database (D35): one Postgres every app's process opens,
// kept in the checkout's .corral/postgres. The same embedded binary as the
// Postgres tests, so a checkout needs neither Docker nor a system Postgres,
// and agents can run it inside the runner container. Loopback only.
export async function startDevPostgres(dataDir: string, port: number): Promise<{ url: string, close(): Promise<void> }> {
  let output = ''
  const capture = (message: unknown) => {
    output = (output + String(message)).slice(-16_384)
  }
  const fresh = !existsSync(join(dataDir, 'PG_VERSION'))
  await mkdir(dataDir, { recursive: true })
  const postgres = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: 'postgres',
    password: 'postgres',
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: capture,
    onError: capture
  })
  try {
    if (fresh) await postgres.initialise()
    await postgres.start()
    const admin = new pg.Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` })
    await admin.connect()
    try {
      const exists = await admin.query('select 1 from pg_database where datname = $1', ['corral'])
      if (!exists.rowCount) await admin.query('create database corral')
    } finally {
      await admin.end()
    }
  } catch (error) {
    await stop(postgres).catch(() => {})
    throw operationError(`Starting the dev Postgres in ${dataDir}\n${output}`, error ?? new Error('Postgres exited before reporting readiness'), [])
  }
  return { url: `postgres://postgres:postgres@127.0.0.1:${port}/corral`, close: () => stop(postgres) }
}
