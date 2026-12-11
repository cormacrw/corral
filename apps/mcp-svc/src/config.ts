import { parsePortEnv, requiredEnv } from '@corral/stable/service-runtime'

// Everything environment-specific comes from env vars (D12). The defaults are
// for local development only; the image sets every value explicitly.
export interface McpConfig {
  host: string
  port: number
  // The Corral database (D35): the tokens are in its corral schema
  databaseUrl: string
  // The Stable service, whose registry says where every app's tools are
  // (D37), and the token every Corral app shares, which they're called with
  stableUrl: string
  appToken: string
}

export const DEFAULT_MCP_PORT = 4500

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  return {
    host: env.CORRAL_MCP_HOST || '127.0.0.1',
    port: parsePortEnv(env, 'CORRAL_MCP_PORT', DEFAULT_MCP_PORT),
    databaseUrl: requiredEnv(env, 'CORRAL_DATABASE_URL', 'the gateway checks MCP tokens in the Corral database'),
    stableUrl: requiredEnv(env, 'CORRAL_STABLE_URL', 'Stable lists every app\'s tools'),
    appToken: requiredEnv(env, 'CORRAL_STABLE_APP_TOKEN', 'the gateway attaches to Stable and calls apps\' tools with it')
  }
}
