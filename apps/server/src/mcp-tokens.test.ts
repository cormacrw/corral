import type { CreatedMcpToken, McpSettings, McpToken } from '@corral/contracts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'

// Settings → MCP and the gateway at /mcp (D37): the human makes a token for
// an agent outside Corral, which connects with it, reads Factory, and is cut
// off when the token is revoked
describe('MCP tokens and the gateway', () => {
  let t: TestApp
  const clients: Client[] = []

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
  })

  afterAll(async () => {
    for (const client of clients) await client.close().catch(() => {})
    await t?.close()
  })

  async function connect(secret: string) {
    const client = new Client({ name: 'laptop-claude', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', t.server!.url), { requestInit: { headers: { authorization: `Bearer ${secret}` } } }))
    clients.push(client)
    return client
  }

  it('offers only toolsets that work outside Corral', async () => {
    const settings = await (await t.request('GET', '/api/mcp')).json() as McpSettings
    const toolsets = settings.toolsets.map(set => set.toolset)
    expect(toolsets).toEqual(expect.arrayContaining(['factory.read', 'stable.read']))
    expect(toolsets).not.toContain('factory.act')
    // Stable's other tools always take a card
    expect(toolsets).not.toContain('stable.act')
    const refused = await t.request('POST', '/api/mcp/tokens', { name: 'Sneaky', toolsets: ['factory.act'] })
    expect(refused.status).toBe(400)
  })

  it('shows a token\'s secret once, lets an agent in with it, and records who connected', async () => {
    const created = await t.request('POST', '/api/mcp/tokens', { name: 'Laptop Claude', toolsets: ['factory.read'] })
    expect(created.status).toBe(201)
    const { token, secret } = await created.json() as CreatedMcpToken
    expect(secret.endsWith(token.hint)).toBe(true)
    const listed = await (await t.request('GET', '/api/mcp/tokens')).json() as McpToken[]
    expect(JSON.stringify(listed)).not.toContain(secret)

    const agent = await connect(secret)
    const names = (await agent.listTools()).tools.map(tool => tool.name)
    expect(names).toContain('list_projects')
    expect(names).not.toContain('create_task')
    expect(names).not.toContain('stable_list_machines')
    const projects = await agent.callTool({ name: 'list_projects', arguments: {} })
    expect(projects.isError).toBeFalsy()

    const after = await (await t.request('GET', '/api/mcp/tokens')).json() as McpToken[]
    expect(after.find(row => row.id === token.id)).toMatchObject({ lastClient: 'laptop-claude', lastUsedAt: expect.any(String) })
  })

  it('cuts an agent off as soon as its token is revoked', async () => {
    const { token, secret } = await (await t.request('POST', '/api/mcp/tokens', { name: 'Desktop', toolsets: ['factory.read'] })).json() as CreatedMcpToken
    const agent = await connect(secret)
    expect((await t.request('DELETE', `/api/mcp/tokens/${token.id}`)).status).toBe(204)
    await expect(agent.callTool({ name: 'list_projects', arguments: {} })).rejects.toThrow()
    await expect(connect(secret)).rejects.toThrow()
    expect((await t.request('DELETE', `/api/mcp/tokens/${token.id}`)).status).toBe(404)
  })
})
