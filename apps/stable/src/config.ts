import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

// Everything environment-specific comes from env vars (D12). The defaults are
// for local development only; the image sets every value explicitly.
export interface StableConfig {
  // The internal listener: runners on the private network, apps' /apps
  // sockets and the /api/stable API behind the web app
  host: string
  port: number
  // The runner-only listener for other machines (D25), e.g. on the tailnet
  runnerListen: { host: string, port: number } | undefined
  // All runners may share one token (D25); enrolled machines have their own
  runnerToken: string | undefined
  // Apps (Factory, Docs, …) attach with this
  appToken: string
  // Holds machines.json: join tokens and machine credentials, hashed
  dataDir: string
  // What "Add machine" tells a new machine to dial, and to clone
  joinUrl: string | undefined
  repositoryUrl: string | undefined
  // The commit this image was built from; runners on another commit are behind
  buildSha: string
}

export const DEFAULT_STABLE_PORT = 4300

export function loadConfig(env: NodeJS.ProcessEnv = process.env): StableConfig {
  if (!env.CORRAL_STABLE_APP_TOKEN) throw new Error('CORRAL_STABLE_APP_TOKEN is required: apps attach to Stable with it')
  return {
    host: env.CORRAL_STABLE_HOST || '127.0.0.1',
    port: parsePort(env.CORRAL_STABLE_PORT, DEFAULT_STABLE_PORT),
    runnerListen: env.CORRAL_RUNNER_LISTEN ? parseListen(env.CORRAL_RUNNER_LISTEN) : undefined,
    runnerToken: env.CORRAL_RUNNER_TOKEN || undefined,
    appToken: env.CORRAL_STABLE_APP_TOKEN,
    dataDir: resolve(env.CORRAL_STABLE_DATA_DIR || join(homedir(), '.corral', 'stable')),
    joinUrl: env.CORRAL_STABLE_JOIN_URL || undefined,
    repositoryUrl: env.CORRAL_STABLE_REPOSITORY_URL || undefined,
    buildSha: env.CORRAL_BUILD_SHA || 'development'
  }
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`CORRAL_STABLE_PORT must be a port number, got "${value}"`)
  return port
}

function parseListen(value: string): { host: string, port: number } {
  const match = /^(\[[^\]]+\]|[^:/]+):(\d+)$/.exec(value)
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) {
    throw new Error('CORRAL_RUNNER_LISTEN must be host:port (IPv6: [address]:port)')
  }
  return { host: match[1]!.replace(/^\[|\]$/g, ''), port: Number(match[2]) }
}
