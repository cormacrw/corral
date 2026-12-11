import { AppToolbox } from '@corral/app-tools'
import { openDatabase, type DatabaseHandle } from '@corral/db'
import { McpTokens } from '@corral/mcp-tokens'
import type { AppPeer } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { listenHttp } from '@corral/stable/service-runtime'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { McpConfig } from './config.ts'
import { McpGateway } from './gateway.ts'

export interface RunningMcp {
  url: string
  gateway: McpGateway
  stop(): Promise<void>
}

const MCP_APP = 'mcp'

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
  const stopFollowing = toolbox.follow(stable, config.appToken)
  const gateway = new McpGateway({ toolbox, auth: new McpTokens({ db: database.db, toolbox, url: null }) })
  stable.start()

  const root = new Hono()
  root.onError((error, context) => {
    console.error('MCP gateway error', error)
    return context.json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }, 500)
  })
  root.get('/api/health', c => c.json({ ok: true, stable: stable.connected }))
  root.route('/mcp', gateway.routes())

  try {
    const listener = await listenHttp(serve, root, config.host, config.port)
    return {
      url: listener.url,
      gateway,
      stop: async () => {
        stopFollowing()
        stable.close()
        await gateway.close()
        await listener.close()
        if (!options.database) await database.close()
      }
    }
  } catch (error) {
    stopFollowing()
    stable.close()
    await gateway.close().catch(() => {})
    if (!options.database) await database.close().catch(() => {})
    throw error
  }
}
