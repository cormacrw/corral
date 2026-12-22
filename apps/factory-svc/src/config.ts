import { DEFAULT_SERVER_PORT } from '@corral/contracts'
import { DEFAULT_SLOW_QUERY_MS } from '@corral/db'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

// Everything environment-specific comes from env vars (D12). The defaults are
// for local development only; the Docker images set every value explicitly.
export interface ServerConfig {
  runnerToken: string | undefined
  runnerListen: { host: string, port: number } | undefined
  // The standalone Stable service, which runners dial instead of this server
  // (D34). Unset: Stable runs inside this process, as in tests and the demo.
  stable: { url: string, appToken: string } | undefined
  // The token Corral's apps share (CORRAL_STABLE_APP_TOKEN), which other apps
  // also call Factory's agent tools with (D36). Unset: those are refused.
  appToken: string | undefined
  // Where other Corral apps reach this server (CORRAL_FACTORY_URL): Factory
  // registers its agent tools there with Stable (D37). Unset: other apps
  // don't get Factory's tools.
  factoryUrl: string | undefined
  // Where agents outside Corral connect (CORRAL_MCP_URL), shown in Settings
  // → MCP: the public address once it's behind the tunnel. Unset: the
  // gateway's own /mcp (CORRAL_MCP_GATEWAY_URL, D37), or this server's when
  // it's embedded (the demo).
  mcpUrl: string | undefined
  // The Reins service (D36), which needs the app token. Factory needs it
  // unless Reins is embedded (apps/demo-svc, tests).
  reinsUrl: string | undefined
  // Standalone Design (D41), for session versions' pins and Send to Factory
  designUrl: string | undefined
  // How long a conversation's CLI process outlives its turn, for embedded Reins
  warmSeconds: number
  // Holds pgdata/ and blobs/ (docs/architecture.md, Layout on disk)
  dataDir: string
  host: string
  port: number
  // Set for Postgres (deployed instance, CI); unset uses PGlite in dataDir (D14)
  databaseUrl: string | undefined
  // Where people open Corral, for links in PR bodies (the web origin)
  publicUrl: string
  // A demo instance (`pnpm dev:demo`): a saved fake GitHub and a demo runner
  // instead of real ones (src/demo/). Never set in a deployment.
  demo: boolean
  // The commit this image was built from; runners on another commit are told to update
  buildSha: string
  // Requests and queries slower than these are logged
  slowRequestMs: number
  slowQueryMs: number
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const runnerToken = env.CORRAL_RUNNER_TOKEN || undefined
  if (env.CORRAL_RUNNER_LISTEN && !runnerToken) {
    throw new Error('CORRAL_RUNNER_TOKEN is required for CORRAL_RUNNER_LISTEN')
  }
  const stableUrl = env.CORRAL_STABLE_URL ? parseUrl('CORRAL_STABLE_URL', env.CORRAL_STABLE_URL) : undefined
  if (stableUrl && !env.CORRAL_STABLE_APP_TOKEN) {
    throw new Error('CORRAL_STABLE_APP_TOKEN is required for CORRAL_STABLE_URL')
  }
  if (stableUrl && env.CORRAL_RUNNER_LISTEN) {
    throw new Error('CORRAL_RUNNER_LISTEN is for an embedded Stable; with CORRAL_STABLE_URL runners dial the Stable service')
  }
  const reinsUrl = env.CORRAL_REINS_URL ? parseUrl('CORRAL_REINS_URL', env.CORRAL_REINS_URL) : undefined
  if (reinsUrl && !env.CORRAL_STABLE_APP_TOKEN) {
    throw new Error('CORRAL_STABLE_APP_TOKEN is required for CORRAL_REINS_URL: Factory and Reins call each other with it')
  }
  const designUrl = env.CORRAL_DESIGN_URL && env.CORRAL_STABLE_APP_TOKEN ? parseUrl('CORRAL_DESIGN_URL', env.CORRAL_DESIGN_URL) : undefined
  if (env.CORRAL_DESIGN_URL && !env.CORRAL_STABLE_APP_TOKEN) {
    console.warn('Factory: CORRAL_DESIGN_URL is ignored without CORRAL_STABLE_APP_TOKEN, so session versions can\'t be pinned or sent to Factory')
  }
  return {
    runnerToken,
    reinsUrl,
    designUrl,
    warmSeconds: parseWarmSeconds(env.CORRAL_PM_WARM_SECONDS),
    stable: stableUrl ? { url: stableUrl, appToken: env.CORRAL_STABLE_APP_TOKEN! } : undefined,
    appToken: env.CORRAL_STABLE_APP_TOKEN || undefined,
    factoryUrl: env.CORRAL_FACTORY_URL ? parseUrl('CORRAL_FACTORY_URL', env.CORRAL_FACTORY_URL) : undefined,
    mcpUrl: mcpUrl(env),
    runnerListen: env.CORRAL_RUNNER_LISTEN ? parseListen(env.CORRAL_RUNNER_LISTEN) : undefined,
    dataDir: resolve(env.CORRAL_SERVER_DATA_DIR || join(homedir(), '.corral', 'server')),
    host: env.CORRAL_SERVER_HOST || '127.0.0.1',
    port: parsePort(env.CORRAL_SERVER_PORT, DEFAULT_SERVER_PORT),
    databaseUrl: env.CORRAL_DATABASE_URL || undefined,
    publicUrl: parseUrl('CORRAL_PUBLIC_URL', env.CORRAL_PUBLIC_URL || 'http://localhost:3000'),
    demo: env.CORRAL_DEMO === '1',
    buildSha: env.CORRAL_BUILD_SHA || 'development',
    slowRequestMs: parseThreshold(env.CORRAL_SLOW_REQUEST_MS, 500),
    slowQueryMs: parseThreshold(env.CORRAL_SLOW_QUERY_MS, DEFAULT_SLOW_QUERY_MS)
  }
}

export function parseWarmSeconds(value: string | undefined): number {
  if (value === undefined || value === '') return 300
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 0) throw new Error(`CORRAL_PM_WARM_SECONDS must be a whole number of seconds, got "${value}"`)
  return seconds
}

function mcpUrl(env: NodeJS.ProcessEnv): string | undefined {
  if (env.CORRAL_MCP_URL) return parseUrl('CORRAL_MCP_URL', env.CORRAL_MCP_URL)
  const base = env.CORRAL_MCP_GATEWAY_URL || env.CORRAL_FACTORY_URL
  return base ? `${parseUrl(env.CORRAL_MCP_GATEWAY_URL ? 'CORRAL_MCP_GATEWAY_URL' : 'CORRAL_FACTORY_URL', base)}/mcp` : undefined
}

function parseUrl(name: string, value: string): string {
  if (!URL.canParse(value)) throw new Error(`${name} must be a URL, got "${value}"`)
  return value.replace(/\/+$/, '')
}

// A bad value falls back to the default rather than stopping the server
function parseThreshold(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback
  const threshold = Number(value)
  return Number.isFinite(threshold) && threshold >= 0 ? threshold : fallback
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`CORRAL_SERVER_PORT must be a port number, got "${value}"`)
  }
  return port
}

function parseListen(value: string): { host: string, port: number } {
  const match = /^(\[[^\]]+\]|[^:/]+):(\d+)$/.exec(value)
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) {
    throw new Error('CORRAL_RUNNER_LISTEN must be host:port (IPv6: [address]:port)')
  }
  return { host: match[1]!.replace(/^\[|\]$/g, ''), port: Number(match[2]) }
}
