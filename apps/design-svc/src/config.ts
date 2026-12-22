import { parseNonNegativeIntEnv, parsePortEnv, requiredEnv } from '@corral/stable/service-runtime'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

// Everything environment-specific comes from env vars (D12). The defaults are
// for local development only; the image sets every value explicitly.
export interface DesignConfig {
  host: string
  port: number
  // The Corral database (D35): Design keeps everything in the design schema
  databaseUrl: string
  // The Stable service its builds and GitHub reads run through (D34), and
  // the token every Corral app shares
  stableUrl: string
  appToken: string
  // Where catalog bundles are kept, content-addressed (D8)
  dataDir: string
  // How often every project's default branch is read; 0 only on request
  refreshMinutes: number
  buildTimeoutSeconds: number
  // Whether catalog builds are placed on runners. Off until every runner has
  // Design's capability (apps/runner/src/design): attaching the `design` app
  // makes Stable drain each runner with no code for it, for all apps' work.
  builds: boolean
  // Factory, for designer agents' load (D40); sessions wait without it
  factoryUrl: string | null
  // Reins, where a sent version opens its Plan session (D41)
  reinsUrl: string | null
}

export const DEFAULT_DESIGN_PORT = 4700

export function loadConfig(env: NodeJS.ProcessEnv = process.env): DesignConfig {
  const buildTimeoutSeconds = parseNonNegativeIntEnv(env, 'CORRAL_DESIGN_BUILD_TIMEOUT_SECONDS', 15 * 60)
  if (buildTimeoutSeconds < 1) throw new Error('CORRAL_DESIGN_BUILD_TIMEOUT_SECONDS must be at least 1')
  return {
    host: env.CORRAL_DESIGN_HOST || '127.0.0.1',
    port: parsePortEnv(env, 'CORRAL_DESIGN_PORT', DEFAULT_DESIGN_PORT),
    databaseUrl: requiredEnv(env, 'CORRAL_DATABASE_URL', 'Design keeps its catalogs in the Corral database'),
    stableUrl: requiredEnv(env, 'CORRAL_STABLE_URL', 'catalog builds and GitHub reads run on Stable\'s runners'),
    appToken: requiredEnv(env, 'CORRAL_STABLE_APP_TOKEN', 'Design attaches to Stable with it'),
    dataDir: resolve(env.CORRAL_DESIGN_DATA_DIR || join(homedir(), '.corral', 'design')),
    refreshMinutes: parseNonNegativeIntEnv(env, 'CORRAL_DESIGN_REFRESH_MINUTES', 5),
    buildTimeoutSeconds,
    builds: env.CORRAL_DESIGN_BUILDS === '1',
    factoryUrl: env.CORRAL_FACTORY_URL || null,
    reinsUrl: env.CORRAL_REINS_URL || null
  }
}
