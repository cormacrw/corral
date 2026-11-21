import { AppToolbox } from '@corral/app-tools'
import { openDatabase, type DatabaseHandle } from '@corral/db'
import { McpGateway } from '@corral/mcp-gateway'
import { McpTokens } from '@corral/mcp-gateway/tokens'
import type { AppPeer } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { serve, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import type { McpConfig } from './config.ts'

export interface RunningMcp {
  url: string
  gateway: McpGateway
  stop(): Promise<void>
}

export const MCP_APP = 'mcp'

// The gateway runs nothing on runners: it attaches to Stable only to hear
// its registry, and answers every runner question at once
const QUIET: AppPeer = { runnerConnected: async () => {}, runnerHeartbeat: () => {}, runnerDisconnected: () => {}, message: () => {}, status: () => {} }

// The Corral MCP gateway on its own (D37, docs/mcp.md): every app's tools
// for agents outside Corral, at /mcp. Stable's registry says where the tools
// are; the Corral database holds the tokens Settings → MCP makes.
export async function startMcp(config: McpConfig, options: { database?: DatabaseHandle } = {}): Promise<RunningMcp> {
  const database = options.database ?? await openDatabase({ driver: 'postgres', url: config.databaseUrl })
  // Stable's tools at the Stable service; every other app's from its registry
  const toolbox = new AppToolbox([{ kind: 'remote', app: 'stable', url: config.stableUrl, token: config.appToken }])
  const stable = new StableAppClient(config.stableUrl, { app: MCP_APP, toolContract: null, token: config.appToken, peer: QUIET })
  toolbox.follow(stable, config.appToken)
  stable.start()
  const gateway = new McpGateway({ toolbox, auth: new McpTokens({ db: database.db, toolbox, url: null }) })

  const root = new Hono()
  root.get('/api/health', c => c.json({ ok: true, stable: stable.connected }))
  root.all('/mcp', c => gateway.handle(c.req.raw))
  let server!: ServerType
  const url = await new Promise<string>((resolve, reject) => {
    server = serve({ fetch: root.fetch, hostname: config.host, port: config.port }, (info: AddressInfo) => {
      resolve(`http://${info.address.includes(':') ? `[${info.address}]` : info.address}:${info.port}`)
    })
    server.once('error', reject)
  })
  return {
    url,
    gateway,
    stop: async () => {
      stable.close()
      await gateway.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        if ('closeAllConnections' in server) (server as { closeAllConnections(): void }).closeAllConnections()
      })
      if (!options.database) await database.close()
    }
  }
}
