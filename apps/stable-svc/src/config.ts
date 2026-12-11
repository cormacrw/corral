import { parsePortEnv, requiredEnv } from '@corral/stable/service-runtime'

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
  // The Corral database (D35); Stable keeps its machines in the stable
  // schema. Unset keeps them in memory, forgotten on restart.
  databaseUrl: string | undefined
  // What "Add machine" tells a new machine to dial, and to clone
  joinUrl: string | undefined
  repositoryUrl: string | undefined
  // The commit this image was built from; runners on another commit are behind
  buildSha: string
}

export const DEFAULT_STABLE_PORT = 4300

export function loadConfig(env: NodeJS.ProcessEnv = process.env): StableConfig {
  return {
    host: env.CORRAL_STABLE_HOST || '127.0.0.1',
    port: parsePortEnv(env, 'CORRAL_STABLE_PORT', DEFAULT_STABLE_PORT),
    runnerListen: env.CORRAL_RUNNER_LISTEN ? parseListen(env.CORRAL_RUNNER_LISTEN) : undefined,
    runnerToken: env.CORRAL_RUNNER_TOKEN || undefined,
    appToken: requiredEnv(env, 'CORRAL_STABLE_APP_TOKEN', 'apps attach to Stable with it'),
    databaseUrl: env.CORRAL_DATABASE_URL || undefined,
    joinUrl: env.CORRAL_STABLE_JOIN_URL || undefined,
    repositoryUrl: env.CORRAL_STABLE_REPOSITORY_URL || undefined,
    buildSha: env.CORRAL_BUILD_SHA || 'development'
  }
}

function parseListen(value: string): { host: string, port: number } {
  const match = /^(\[[^\s\]]+\]|[^\s:/]+):(\d+)$/.exec(value.trim())
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) {
    throw new Error('CORRAL_RUNNER_LISTEN must be host:port (IPv6: [address]:port)')
  }
  return { host: match[1]!.replace(/^\[|\]$/g, ''), port: Number(match[2]) }
}
