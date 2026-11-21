// Everything environment-specific comes from env vars (D12). The defaults are
// for local development only; the image sets every value explicitly.
export interface ReinsConfig {
  host: string
  port: number
  // The Corral database (D35): Reins keeps its conversations in the reins schema
  databaseUrl: string
  // The Stable service Juno's turns run through (D34), and the token every
  // Corral app shares, which Factory and Reins also call each other with
  stableUrl: string
  appToken: string
  // Factory's server: its agent tools, proposals and recovery stops (D36)
  factoryUrl: string
  // Other apps whose agent tools Juno gets, `name=url` pairs (D35)
  appTools: { app: string, url: string }[]
  // How long a conversation's CLI process outlives its turn
  warmSeconds: number
}

export const DEFAULT_REINS_PORT = 4400

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ReinsConfig {
  const required = (name: string, why: string) => {
    const value = env[name]
    if (!value) throw new Error(`${name} is required: ${why}`)
    return value
  }
  return {
    host: env.CORRAL_REINS_HOST || '127.0.0.1',
    port: parsePort(env.CORRAL_REINS_PORT, DEFAULT_REINS_PORT),
    databaseUrl: required('CORRAL_DATABASE_URL', 'Reins keeps its conversations in the Corral database'),
    stableUrl: required('CORRAL_STABLE_URL', 'Juno\'s turns run on Stable\'s runners'),
    appToken: required('CORRAL_STABLE_APP_TOKEN', 'Reins attaches to Stable and calls Factory with it'),
    factoryUrl: required('CORRAL_FACTORY_URL', 'Juno uses Factory\'s tools, and Factory keeps the proposals'),
    appTools: parseAppTools(env.CORRAL_APP_TOOLS),
    warmSeconds: parseSeconds(env.CORRAL_PM_WARM_SECONDS, 300)
  }
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`CORRAL_REINS_PORT must be a port number, got "${value}"`)
  return port
}

function parseSeconds(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 0) throw new Error(`CORRAL_PM_WARM_SECONDS must be a whole number of seconds, got "${value}"`)
  return seconds
}

function parseAppTools(value: string | undefined): { app: string, url: string }[] {
  if (!value?.trim()) return []
  return value.split(',').map(pair => pair.trim()).filter(Boolean).map((pair) => {
    const [app, url] = pair.split('=')
    if (!app || !url || !URL.canParse(url)) throw new Error(`CORRAL_APP_TOOLS must be name=url pairs, got "${pair}"`)
    return { app, url }
  })
}
