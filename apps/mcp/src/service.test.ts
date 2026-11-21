import { appToolRoutes, catalogueHash, defineTool } from '@corral/app-tools'
import type { DatabaseHandle } from '@corral/db'
import { createTestDatabase } from '@corral/db/testing'
import { McpTokens } from '@corral/mcp-gateway/tokens'
import { STABLE_MAX_MESSAGE_BYTES, StableHub } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { mountStable } from '@corral/stable/http'
import { serve, type ServerType } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { startMcp } from './service.ts'

// The gateway on its own (D37): it attaches to a real Stable for the
// registry, lists an app that registered there, and calls it for a token
const APP_TOKEN = 'app-secret'
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function listen(root: Hono, onServer: (server: ServerType) => void = () => {}): Promise<string> {
  return new Promise((resolve) => {
    const server = serve({ fetch: root.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => resolve(`http://127.0.0.1:${info.port}`))
    onServer(server)
    cleanups.push(() => new Promise<void>((done) => {
      server.close(() => done())
      if ('closeAllConnections' in server) (server as { closeAllConnections(): void }).closeAllConnections()
    }))
  })
}

async function stable(): Promise<{ hub: StableHub, url: string }> {
  const hub = new StableHub({ commit: 'abc' })
  const root = new Hono()
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app: root })
  wss.options.maxPayload = STABLE_MAX_MESSAGE_BYTES
  mountStable(root, upgradeWebSocket, { hub, enrollment: null, appToken: APP_TOKEN })
  const url = await listen(root, injectWebSocket)
  cleanups.push(() => {
    for (const client of wss.clients) client.terminate()
  })
  return { hub, url }
}

// A wiki app: its tools over HTTP, and its link to Stable registering them
async function wiki(stableUrl: string): Promise<void> {
  const tools = [defineTool({ name: 'wiki_search', description: 'Searches the wiki', input: z.object({ query: z.string() }), confirm: 'never', toolset: 'wiki.read', run: async input => ({ pages: [`About ${input.query}`] }) })]
  const url = await listen(new Hono().route('/api/agent-tools', appToolRoutes('wiki', tools, APP_TOKEN)))
  const link = new StableAppClient(stableUrl, { app: 'wiki', toolContract: null, token: APP_TOKEN, peer: { runnerConnected: async () => {}, runnerHeartbeat: () => {}, runnerDisconnected: () => {}, message: () => {}, status: () => {} } })
  link.registerTools({ url, catalogueHash: catalogueHash('wiki', tools) })
  link.start()
  cleanups.push(() => link.close())
}

describe('the standalone MCP gateway', () => {
  it('serves the tools of apps in Stable\'s registry to a token, and holds Stable back from no runner', async () => {
    const s = await stable()
    await wiki(s.url)
    const database = await createTestDatabase('pglite')
    cleanups.push(() => database.close())
    const running = await startMcp({ host: '127.0.0.1', port: 0, databaseUrl: 'unused', stableUrl: s.url, appToken: APP_TOKEN }, { database })
    cleanups.push(() => running.stop())

    // Made as Settings → MCP makes it, in the table the gateway reads
    const secret = await secretFor(database, 'wiki.read')

    const agent = new Client({ name: 'laptop-claude', version: '1' })
    await agent.connect(new StreamableHTTPClientTransport(new URL('/mcp', running.url), { requestInit: { headers: { authorization: `Bearer ${secret}` } } }))
    cleanups.push(() => agent.close())
    // The registry reaches the gateway on its own link; the list follows it
    await vi.waitFor(async () => expect((await agent.listTools()).tools.map(tool => tool.name)).toEqual(['wiki_search']))
    const result = await agent.callTool({ name: 'wiki_search', arguments: { query: 'auth' } })
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({ pages: ['About auth'] })
    // The gateway attached with no runner code
    expect(s.hub.status().runners).toEqual([])
    expect((await fetch(new URL('/api/health', running.url))).ok).toBe(true)
  })
})

// A token as Settings → MCP makes one. Making one checks the toolset is on
// offer, so this tokens service is told the wiki offers it.
async function secretFor(database: DatabaseHandle, toolset: string): Promise<string> {
  const tokens = new McpTokens({ db: database.db, toolbox: { specs: async () => [{ app: 'wiki', name: 'wiki_search', description: '', inputSchema: {}, confirm: 'never', toolset }] }, url: null })
  return (await tokens.create({ name: 'Laptop', toolsets: [toolset] })).secret
}
