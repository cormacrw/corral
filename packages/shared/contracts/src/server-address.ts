// Where the server listens when nothing says otherwise. Docker Compose and the
// images set the same port (docker-compose.yml, apps/factory-svc/Dockerfile).
export const DEFAULT_SERVER_PORT = 4100
export const DEFAULT_SERVER_URL = `http://127.0.0.1:${DEFAULT_SERVER_PORT}`

// What `pnpm dev` writes for this checkout's instance, relative to the repo
// root, so tools and agents can find it
export const DEV_INSTANCE_FILE = '.corral/dev.json'
export interface DevInstance {
  pid: number
  webUrl: string
  serverUrl: string
  // The Stable service runners dial; null when Stable runs inside the server (the demo)
  stableUrl: string | null
  // Reins, the agent app (D36); null in the demo, which runs it inside the server
  reinsUrl: string | null
  // Library (D38); null in the demo, which runs it inside the server
  libraryUrl?: string | null
  // The MCP gateway (D37); null in the demo, which serves /mcp from the server
  mcpUrl?: string | null
  // The shared Corral database every app opens (D35); null in the demo, which uses PGlite
  databaseUrl: string | null
  serverDataDir: string
  runnerDataDir: string
  demo: boolean
}
