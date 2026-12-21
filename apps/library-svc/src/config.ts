import { AGENT_RUNTIMES } from '@corral/core'
import { parseNonNegativeIntEnv, parsePortEnv, requiredEnv } from '@corral/stable/service-runtime'

// Everything environment-specific comes from env vars (D12). The defaults are
// for local development only; the image sets every value explicitly.
export interface LibraryConfig {
  host: string
  port: number
  // The Corral database (D35): Library keeps everything in the library schema
  databaseUrl: string
  // The Stable service the librarian's turns and GitHub reads run through
  // (D34), and the token every Corral app shares
  stableUrl: string
  appToken: string
  // Where other apps reach Library (CORRAL_LIBRARY_URL): its tools are
  // registered with Stable there (D37)
  url: string
  // How often every source syncs; 0 only on request
  syncMinutes: number
  // CORRAL_LIBRARY_RUNTIME seeds the agent once. Stable owns later changes.
  runtime: string | undefined
}

export const DEFAULT_LIBRARY_PORT = 4600

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LibraryConfig {
  const syncMinutes = parseNonNegativeIntEnv(env, 'CORRAL_LIBRARY_SYNC_MINUTES', 15)
  if (syncMinutes > 24 * 60) throw new Error(`CORRAL_LIBRARY_SYNC_MINUTES must be at most ${24 * 60}`)
  const runtime = env.CORRAL_LIBRARY_RUNTIME?.trim() || undefined
  const runtimes = Object.keys(AGENT_RUNTIMES)
  if (runtime && !runtimes.includes(runtime)) {
    throw new Error(`CORRAL_LIBRARY_RUNTIME must be one of ${runtimes.join(', ')}, got "${runtime}"`)
  }
  return {
    host: env.CORRAL_LIBRARY_HOST || '127.0.0.1',
    port: parsePortEnv(env, 'CORRAL_LIBRARY_PORT', DEFAULT_LIBRARY_PORT),
    databaseUrl: requiredEnv(env, 'CORRAL_DATABASE_URL', 'Library keeps its pages in the Corral database'),
    stableUrl: requiredEnv(env, 'CORRAL_STABLE_URL', 'the librarian runs on Stable\'s runners, which also read GitHub'),
    appToken: requiredEnv(env, 'CORRAL_STABLE_APP_TOKEN', 'Library attaches to Stable and serves its tools with it'),
    url: requiredEnv(env, 'CORRAL_LIBRARY_URL', 'other apps reach Library\'s tools there').replace(/\/+$/, ''),
    syncMinutes,
    runtime
  }
}
