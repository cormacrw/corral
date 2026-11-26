import { AppToolbox, defineTool, type ToolCallRecord } from '@corral/app-tools'
import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { GatewayToken } from '@corral/mcp-tokens'
import { McpGateway } from './gateway.ts'

const calls: ToolCallRecord[] = []
const tools = [
  defineTool({ name: 'wiki_search', description: 'Searches the wiki', input: z.object({ query: z.string() }), confirm: 'never', toolset: 'wiki.read', run: async input => ({ pages: [`About ${input.query}`] }) }),
  defineTool({ name: 'wiki_rewrite', description: 'Rewrites a page', input: z.object({ page: z.string() }), confirm: 'never', toolset: 'wiki.curate', run: async () => 'rewritten' }),
  defineTool({ name: 'wiki_purge', description: 'Purges the wiki', input: z.object({}), confirm: 'always', toolset: 'wiki.read', run: async () => 'purged' }),
  defineTool({
    name: 'wiki_forget',
    description: 'Forgets a page; a pinned one takes a card',
    input: z.object({ page: z.string() }),
    confirm: 'maybe',
    toolset: 'wiki.read',
    card: async input => input.page === 'pinned' ? { summary: 'Forget the pinned page' } : null,
    run: async input => `forgot ${input.page}`
  })
]

// Tokens as the store would answer for them; a test revokes one by deleting it
const tokens = new Map<string, GatewayToken>()
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  calls.length = 0
  tokens.clear()
})

async function gateway(options: { idleMs?: number, now?: () => number } = {}) {
  const toolbox = new AppToolbox([{ kind: 'local', app: 'wiki', tools, hooks: { onCall: record => void calls.push(record) } }])
  const mcp = new McpGateway({
    toolbox,
    auth: { authenticate: async request => tokens.get(request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '') ?? null },
    ...options
  })
  const root = new Hono().route('/mcp', mcp.routes())
  const url = await new Promise<string>((resolve) => {
    const server = serve({ fetch: root.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => resolve(`http://127.0.0.1:${info.port}/mcp`))
    cleanups.push(() => void server.close())
  })
  cleanups.push(() => mcp.close())
  return { mcp, url }
}

async function client(url: string, secret: string) {
  const agent = new Client({ name: 'laptop-claude', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${secret}` } } })
  await agent.connect(transport)
  cleanups.push(() => agent.close())
  return { agent, sessionId: transport.sessionId! }
}

const text = (result: unknown) => ((result as { content: { text: string }[] }).content[0]!.text)

describe('the MCP gateway', () => {
  it('turns away a request without a valid Corral token', async () => {
    const { url } = await gateway()
    await expect(client(url, 'nope')).rejects.toThrow()
    expect((await fetch(url, { method: 'POST' })).status).toBe(401)
  })

  it('offers the token\'s toolsets, without tools that always need a human', async () => {
    const { url } = await gateway()
    tokens.set('s1', { id: 't1', name: 'Laptop', toolsets: ['wiki.read'] })
    const { agent } = await client(url, 's1')
    expect((await agent.listTools()).tools.map(tool => tool.name).sort()).toEqual(['wiki_forget', 'wiki_search'])
  })

  it('calls a tool as the token, naming its client and session', async () => {
    const { url } = await gateway()
    tokens.set('s1', { id: 't1', name: 'Laptop', toolsets: ['wiki.read'] })
    const { agent, sessionId } = await client(url, 's1')
    const result = await agent.callTool({ name: 'wiki_search', arguments: { query: 'auth' } })
    expect(JSON.parse(text(result))).toEqual({ pages: ['About auth'] })
    expect(calls).toEqual([expect.objectContaining({
      tool: 'wiki_search',
      context: expect.objectContaining({ caller: { kind: 'external', tokenId: 't1', tokenName: 'Laptop', client: 'laptop-claude', sessionId }, toolsets: ['wiki.read'], conversationId: null })
    })])
  })

  it('refuses a call that would need a confirm card, and acts on one that doesn\'t', async () => {
    const { url } = await gateway()
    tokens.set('s1', { id: 't1', name: 'Laptop', toolsets: ['wiki.read'] })
    const { agent } = await client(url, 's1')
    const refused = await agent.callTool({ name: 'wiki_forget', arguments: { page: 'pinned' } })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('Forget the pinned page')
    expect(text(await agent.callTool({ name: 'wiki_forget', arguments: { page: 'draft' } }))).toBe('forgot draft')
  })

  it('stops a session as soon as its token is revoked, and keeps sessions to their own token', async () => {
    const { url } = await gateway()
    tokens.set('s1', { id: 't1', name: 'Laptop', toolsets: ['wiki.read'] })
    tokens.set('s2', { id: 't2', name: 'Desktop', toolsets: ['wiki.read'] })
    const { agent, sessionId } = await client(url, 's1')
    const borrowed = await fetch(url, { method: 'POST', headers: { 'authorization': 'Bearer s2', 'mcp-session-id': sessionId, 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) })
    expect(borrowed.status).toBe(403)
    tokens.delete('s1')
    await expect(agent.callTool({ name: 'wiki_search', arguments: { query: 'auth' } })).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it('closes a session left idle, and its client has to start again', async () => {
    let now = 0
    const { mcp, url } = await gateway({ idleMs: 1000, now: () => now })
    tokens.set('s1', { id: 't1', name: 'Laptop', toolsets: ['wiki.read'] })
    const { agent } = await client(url, 's1')
    expect(mcp.sessions).toBe(1)
    now = 5000
    await mcp.closeIdle()
    expect(mcp.sessions).toBe(0)
    await expect(agent.listTools()).rejects.toThrow()
  })
})
