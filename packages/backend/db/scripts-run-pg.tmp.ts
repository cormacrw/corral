import { spawnSync } from 'node:child_process'
import { startTestPostgres } from '@corral/db/test-setup'
const pg = await startTestPostgres()
try {
  const [, , cwd, ...args] = process.argv
  const r = spawnSync('pnpm', ['exec', 'vitest', 'run', ...args], { cwd, stdio: 'inherit', env: { ...process.env, CORRAL_DATABASE_URL: pg.url } })
  process.exitCode = r.status ?? 1
} finally {
  await pg.close()
}
