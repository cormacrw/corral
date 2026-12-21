// `pnpm dev`: starts web, server (Factory), Stable, Reins, Library, the MCP gateway and a runner for this checkout. Several
// checkouts (e.g. agents in separate worktrees) can run at once: each gets its
// own data dir under .corral/ and its own ports, written to .corral/dev.json
// so tools and agents can find this instance. Stable and Reins run as their
// own processes, as when deployed (D34, D36): the runner dials Stable, and
// the server and Reins attach to it.
// They share one Corral database (D35): an embedded Postgres kept in
// .corral/postgres, started here and stopped with the rest.
//
// `pnpm dev:demo` (`--demo`) runs web and apps/demo-svc on a seeded demo
// instead: every service in one process (Factory with Stable, Reins, Library
// and the MCP gateway embedded), data in .corral/demo/server, seeded on first
// start (`--reseed` starts over), a saved fake GitHub and, instead of the
// runner, a demo one that only answers the PM with a note, so no agent ever
// starts (apps/demo-svc/src/seed.ts).
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { DEFAULT_SERVER_PORT, DEV_INSTANCE_FILE, type DevInstance } from '@corral/contracts/client'
import { startDevPostgres } from '@corral/db/dev-postgres'

const root = resolve(import.meta.dirname, '..')
const instanceDir = join(root, '.corral')
const host = '127.0.0.1'
const demo = process.argv.includes('--demo')
const reseed = process.argv.includes('--reseed')
const turboArgs = process.argv.slice(2).filter(arg => arg !== '--demo' && arg !== '--reseed')
const demoDataDir = join(instanceDir, 'demo', 'server')

// Prefer the usual ports so a single instance stays predictable
const serverPort = await pickPort(process.env.CORRAL_SERVER_PORT, DEFAULT_SERVER_PORT)
const webPort = await pickPort(process.env.CORRAL_WEB_PORT, 3000)
const serverUrl = `http://${host}:${serverPort}`
const stablePort = demo ? null : await pickPort(process.env.CORRAL_STABLE_PORT, 4300)
// The demo keeps its own PGlite database with Stable inside the server
const database = demo || process.env.CORRAL_DATABASE_URL
  ? null
  : await startDevPostgres(join(instanceDir, 'postgres'), await pickPort(process.env.CORRAL_DEV_POSTGRES_PORT, 5440))
const stableUrl = stablePort ? `http://${host}:${stablePort}` : null
// Reins too runs as its own process (D36); the demo keeps it inside the server
const reinsPort = demo ? null : await pickPort(process.env.CORRAL_REINS_PORT, 4400)
const reinsUrl = reinsPort ? `http://${host}:${reinsPort}` : null
// And Library (D38); the demo keeps it inside the server
const libraryPort = demo ? null : await pickPort(process.env.CORRAL_LIBRARY_PORT, 4600)
const libraryUrl = libraryPort ? `http://${host}:${libraryPort}` : null
// And Design (D41); the demo keeps it inside the server
const designPort = demo ? null : await pickPort(process.env.CORRAL_DESIGN_PORT, 4700)
const designUrl = designPort ? `http://${host}:${designPort}` : null
// And the MCP gateway (D37); the demo serves /mcp from the server
const mcpPort = demo ? null : await pickPort(process.env.CORRAL_MCP_PORT, 4500)
const mcpUrl = mcpPort ? `http://${host}:${mcpPort}` : null

const env = {
  ...process.env,
  CORRAL_SERVER_HOST: host,
  CORRAL_SERVER_PORT: String(serverPort),
  CORRAL_SERVER_URL: serverUrl,
  // Agents on this machine reach the MCP gateway directly (D37)
  CORRAL_MCP_URL: process.env.CORRAL_MCP_URL || `${mcpUrl ?? serverUrl}/mcp`,
  CORRAL_WEB_PORT: String(webPort),
  // Links in PR bodies point at the web app (D8: PRs link to Corral's evidence page)
  CORRAL_PUBLIC_URL: process.env.CORRAL_PUBLIC_URL || `http://localhost:${webPort}`,
  CORRAL_SERVER_DATA_DIR: demo ? demoDataDir : process.env.CORRAL_SERVER_DATA_DIR || join(instanceDir, 'server'),
  CORRAL_RUNNER_DATA_DIR: process.env.CORRAL_RUNNER_DATA_DIR || join(instanceDir, 'runner'),
  ...(database && { CORRAL_DATABASE_URL: database.url }),
  ...(stableUrl && {
    CORRAL_STABLE_HOST: host,
    CORRAL_STABLE_PORT: String(stablePort),
    CORRAL_STABLE_URL: stableUrl,
    // What Add machine tells another machine to dial: this one, locally
    CORRAL_STABLE_JOIN_URL: process.env.CORRAL_STABLE_JOIN_URL || stableUrl,
    // A fresh secret each start: only this checkout's server attaches
    CORRAL_STABLE_APP_TOKEN: randomBytes(24).toString('base64url'),
    // Where the other apps reach Factory: Reins for its proposals, and every
    // app for its agent tools, which Factory registers with Stable (D37)
    CORRAL_FACTORY_URL: serverUrl
  }),
  ...(reinsUrl && {
    CORRAL_REINS_HOST: host,
    CORRAL_REINS_PORT: String(reinsPort),
    CORRAL_REINS_URL: reinsUrl
  }),
  ...(libraryUrl && {
    CORRAL_LIBRARY_HOST: host,
    CORRAL_LIBRARY_PORT: String(libraryPort),
    CORRAL_LIBRARY_URL: libraryUrl
  }),
  ...(designUrl && {
    CORRAL_DESIGN_HOST: host,
    CORRAL_DESIGN_PORT: String(designPort),
    CORRAL_DESIGN_URL: designUrl,
    CORRAL_DESIGN_DATA_DIR: join(instanceDir, 'design')
  }),
  ...(mcpUrl && {
    CORRAL_MCP_HOST: host,
    CORRAL_MCP_PORT: String(mcpPort),
    CORRAL_MCP_GATEWAY_URL: mcpUrl
  }),
  ...(demo && { CORRAL_DEMO: '1' })
}

if (demo && (reseed || !existsSync(demoDataDir))) {
  const seed = spawnSync(process.execPath, [join(root, 'apps', 'demo-svc', 'src', 'seed.ts'), '--data-dir', demoDataDir, '--force'], { cwd: root, env: { ...env, CORRAL_DEMO_SEEDING_FOR_DEV: '1' }, stdio: 'inherit' })
  if (seed.status !== 0) process.exit(seed.status ?? 1)
}

const instance: DevInstance = {
  pid: process.pid,
  webUrl: `http://localhost:${webPort}`,
  serverUrl,
  stableUrl,
  reinsUrl,
  libraryUrl,
  mcpUrl,
  databaseUrl: database?.url ?? null,
  serverDataDir: env.CORRAL_SERVER_DATA_DIR,
  runnerDataDir: env.CORRAL_RUNNER_DATA_DIR,
  demo
}
await mkdir(instanceDir, { recursive: true })
await writeFile(join(root, DEV_INSTANCE_FILE), JSON.stringify(instance, null, 2) + '\n')
console.log(`corral dev${demo ? ' (demo)' : ''}: web ${instance.webUrl}, server ${serverUrl}${stableUrl ? `, Stable ${stableUrl}` : ''}${reinsUrl ? `, Reins ${reinsUrl}` : ''}${libraryUrl ? `, Library ${libraryUrl}` : ''}${designUrl ? `, Design ${designUrl}` : ''}${mcpUrl ? `, MCP ${mcpUrl}/mcp` : ''} (details in .corral/dev.json)`)

// The demo's one process replaces every service's own
const skipped = demo ? ['runner', 'factory-svc', 'stable-svc', 'reins-svc', 'library-svc', 'design-svc', 'mcp-svc'] : ['demo-svc']
const turbo = spawn('turbo', ['run', 'dev', ...skipped.map(name => `--filter=!@corral/${name}`), ...turboArgs], { cwd: root, env, stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => turbo.kill(signal))
}
// Postgres goes last, once every app has closed its connections
turbo.on('exit', (code) => {
  void (database?.close() ?? Promise.resolve()).finally(() => process.exit(code ?? 1))
})

// An explicitly configured port must be free; otherwise fall back from the
// preferred port to any free one
async function pickPort(configured: string | undefined, preferred: number): Promise<number> {
  if (configured) {
    const port = Number(configured)
    if (!(await isFree(port))) throw new Error(`Port ${port} is already in use`)
    return port
  }
  return (await isFree(preferred)) ? preferred : freePort()
}

// Nuxt listens on `localhost`, which can be ::1 rather than 127.0.0.1, so a
// port is only free if both loopback addresses are
async function isFree(port: number): Promise<boolean> {
  for (const address of ['127.0.0.1', '::1']) {
    if (!(await canListen(port, address))) return false
  }
  return true
}

function canListen(port: number, address: string): Promise<boolean> {
  return new Promise((resolvePort) => {
    const probe = createServer()
    probe.once('error', (error: NodeJS.ErrnoException) => resolvePort(error.code === 'EADDRNOTAVAIL'))
    probe.listen(port, address, () => probe.close(() => resolvePort(true)))
  })
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, host, () => {
      const address = probe.address()
      probe.close(() => typeof address === 'object' && address ? resolvePort(address.port) : reject(new Error('No free port')))
    })
  })
}
