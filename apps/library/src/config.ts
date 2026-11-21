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
  // The CLI the librarian runs on (D18)
  runtime: string | undefined
}

export const DEFAULT_LIBRARY_PORT = 4600

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LibraryConfig {
  const required = (name: string, why: string) => {
    const value = env[name]
    if (!value) throw new Error(`${name} is required: ${why}`)
    return value
  }
  return {
    host: env.CORRAL_LIBRARY_HOST || '127.0.0.1',
    port: parseNumber('CORRAL_LIBRARY_PORT', env.CORRAL_LIBRARY_PORT, DEFAULT_LIBRARY_PORT, 1, 65535),
    databaseUrl: required('CORRAL_DATABASE_URL', 'Library keeps its pages in the Corral database'),
    stableUrl: required('CORRAL_STABLE_URL', 'the librarian runs on Stable\'s runners, which also read GitHub'),
    appToken: required('CORRAL_STABLE_APP_TOKEN', 'Library attaches to Stable and serves its tools with it'),
    url: required('CORRAL_LIBRARY_URL', 'other apps reach Library\'s tools there').replace(/\/+$/, ''),
    syncMinutes: parseNumber('CORRAL_LIBRARY_SYNC_MINUTES', env.CORRAL_LIBRARY_SYNC_MINUTES, 15, 0, 24 * 60),
    runtime: env.CORRAL_LIBRARY_RUNTIME || undefined
  }
}

function parseNumber(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${value}"`)
  return number
}
