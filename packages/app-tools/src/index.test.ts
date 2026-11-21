import { serve } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppToolbox, appToolRoutes, catalogueHash, defineTool, type AppTool, type AppToolContext, type RegisteredToolSource, type ToolCallRecord } from './index.ts'
import { Hono } from 'hono'

const context: AppToolContext = { caller: { kind: 'run', app: 'reins', runId: 't1', role: 'pm' }, toolsets: ['demo.read', 'demo.act'], projectId: null, conversationId: 'c1', actor: { kind: 'agent', role: 'pm' } }
const ran: unknown[] = []
const tools = [
  defineTool({ name: 'demo_echo', description: 'Echoes', input: z.object({ text: z.string() }), confirm: 'never', toolset: 'demo.read', run: async input => input.text }),
  defineTool({ name: 'demo_wipe', description: 'Wipes', input: z.object({ what: z.string() }), confirm: 'always', toolset: 'demo.act', summary: input => `Wipe ${input.what}`, run: async (input) => {
    ran.push(input)
    return 'wiped'
  } })
]

const servers: { close(): void }[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  ran.length = 0
})

async function remote(token = 'secret', served: AppTool[] = tools, onCall?: (record: ToolCallRecord) => void): Promise<string> {
  const root = new Hono().route('/api/agent-tools', appToolRoutes('demo', served, token, onCall ? { onCall } : {}))
  return new Promise((resolve) => {
    const server = serve({ fetch: root.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => resolve(`http://127.0.0.1:${info.port}`))
    servers.push(server)
  })
}

describe('app tools', () => {
  it('lists another app\'s tools as JSON Schema and calls them over HTTP', async () => {
    const box = new AppToolbox([{ kind: 'remote', app: 'demo', url: await remote(), token: 'secret' }])
    expect(await box.specs()).toEqual([
      expect.objectContaining({ app: 'demo', name: 'demo_echo', confirm: 'never', toolset: 'demo.read', inputSchema: expect.objectContaining({ type: 'object', required: ['text'] }) }),
      expect.objectContaining({ name: 'demo_wipe', confirm: 'always' })
    ])
    expect(await box.call('demo_echo', { text: 'hi' }, context)).toEqual({ ok: true, result: 'hi' })
    expect(await box.call('demo_echo', {}, context)).toMatchObject({ ok: false, error: expect.stringContaining('text') })
  })

  it('asks for a card before a confirm-required tool acts, and acts once confirmed', async () => {
    const box = new AppToolbox([{ kind: 'local', app: 'demo', tools }])
    expect(await box.call('demo_wipe', { what: 'the board' }, context)).toEqual({ ok: 'confirm', summary: 'Wipe the board' })
    expect(ran).toEqual([])
    expect(await box.call('demo_wipe', { what: 'the board' }, context, true)).toEqual({ ok: true, result: 'wiped' })
    expect(ran).toEqual([{ what: 'the board' }])
  })

  it('lets a tool decide per call, and hands the card\'s prepared value back on Confirm', async () => {
    const limits = new Map([['a', 5]])
    const setLimit = defineTool({
      name: 'demo_set_limit',
      description: 'Sets a limit; lowering one takes a card',
      input: z.object({ name: z.string(), limit: z.number() }),
      confirm: 'maybe',
      toolset: 'demo.act',
      card: async input => input.limit < limits.get(input.name)! ? { summary: `Lower ${input.name} to ${input.limit}`, prepared: { was: limits.get(input.name) } } : null,
      run: async (input, _context, call) => {
        if (call.confirmed && (call.prepared as { was?: number } | undefined)?.was !== limits.get(input.name)) throw new Error('The target of this action has changed')
        limits.set(input.name, input.limit)
        return limits.get(input.name)
      }
    })
    const box = new AppToolbox([{ kind: 'remote', app: 'demo', url: await remote('secret', [setLimit]), token: 'secret' }])
    expect(await box.spec('demo_set_limit')).toMatchObject({ confirm: 'maybe' })
    expect(await box.call('demo_set_limit', { name: 'a', limit: 8 }, context)).toEqual({ ok: true, result: 8 })
    const card = await box.call('demo_set_limit', { name: 'a', limit: 2 }, context)
    expect(card).toEqual({ ok: 'confirm', summary: 'Lower a to 2', prepared: { was: 8 } })
    expect(limits.get('a')).toBe(8)
    limits.set('a', 9)
    expect(await box.call('demo_set_limit', { name: 'a', limit: 2 }, context, true, { was: 8 })).toEqual({ ok: false, error: 'The target of this action has changed' })
    expect(await box.call('demo_set_limit', { name: 'a', limit: 2 }, context, true, { was: 9 })).toEqual({ ok: true, result: 2 })
  })

  it('refuses a tool outside the caller\'s toolsets, before it runs or asks for a card', async () => {
    const box = new AppToolbox([{ kind: 'local', app: 'demo', tools }])
    const reader = { ...context, toolsets: ['demo.read'] }
    expect(await box.call('demo_echo', { text: 'hi' }, reader)).toEqual({ ok: true, result: 'hi' })
    expect(await box.call('demo_wipe', { what: 'the board' }, reader)).toMatchObject({ ok: false, error: expect.stringContaining('demo.act') })
    expect(await box.call('demo_wipe', { what: 'the board' }, reader, true)).toMatchObject({ ok: false })
    expect(ran).toEqual([])
    expect(await box.toolsets()).toEqual(['demo.read', 'demo.act'])
  })

  it('tells the owning app who made each call and how it went', async () => {
    const records: ToolCallRecord[] = []
    const outside: AppToolContext = { caller: { kind: 'external', tokenId: 'k1', tokenName: 'Laptop', client: 'claude-code', sessionId: 's1' }, toolsets: ['demo.read'], projectId: null, conversationId: null, actor: null }
    const box = new AppToolbox([{ kind: 'remote', app: 'demo', url: await remote('secret', tools, record => void records.push(record)), token: 'secret' }])
    await box.call('demo_echo', { text: 'hi' }, outside)
    await box.call('demo_wipe', { what: 'x' }, outside)
    expect(records).toEqual([
      expect.objectContaining({ tool: 'demo_echo', toolset: 'demo.read', input: { text: 'hi' }, context: outside, outcome: { ok: true, result: 'hi' } }),
      expect.objectContaining({ tool: 'demo_wipe', toolset: 'demo.act', outcome: expect.objectContaining({ ok: false }) })
    ])
  })

  it('refuses a call that doesn\'t say who is calling', async () => {
    const box = new AppToolbox([{ kind: 'local', app: 'demo', tools }])
    expect(await box.call('demo_echo', { text: 'hi' }, { conversationId: 'c1', projectId: null, actor: null } as unknown as AppToolContext)).toMatchObject({ ok: false, error: expect.stringContaining('caller') })
  })

  it('follows the registry: takes the apps it lists, keeps its own sources, and relists when one changes', async () => {
    let listener: (apps: RegisteredToolSource[]) => void = () => {}
    const registry = { tools: () => [] as RegisteredToolSource[], onTools: (l: typeof listener) => (listener = l, () => {}) }
    const box = new AppToolbox([{ kind: 'local', app: 'other', tools: [tools[0]!] }])
    box.follow(registry, 'secret')
    expect((await box.specs()).map(spec => spec.app)).toEqual(['other'])
    const url = await remote('secret', tools)
    // An app the registry lists that the toolbox was also given keeps the given source
    listener([{ app: 'demo', url, catalogueHash: catalogueHash('demo', tools) }, { app: 'other', url: 'http://unreachable.invalid', catalogueHash: 'x' }])
    expect((await box.specs()).map(spec => `${spec.app}.${spec.name}`)).toEqual(['other.demo_echo', 'demo.demo_echo', 'demo.demo_wipe'])
    expect(await box.call('demo_echo', { text: 'via the registry' }, context)).toEqual({ ok: true, result: 'via the registry' })
    // An app that leaves the registry leaves the toolbox
    listener([])
    expect((await box.specs()).map(spec => spec.app)).toEqual(['other'])
  })

  it('hashes a catalogue so any change to a tool changes the hash', () => {
    expect(catalogueHash('demo', tools)).toBe(catalogueHash('demo', [...tools]))
    expect(catalogueHash('demo', tools)).not.toBe(catalogueHash('demo', [tools[0]!]))
    expect(catalogueHash('demo', tools)).not.toBe(catalogueHash('demo', [{ ...tools[0]!, description: 'Repeats' }, tools[1]!]))
  })

  it('leaves out an app it can\'t reach, or that refuses its token', async () => {
    const box = new AppToolbox([
      { kind: 'remote', app: 'demo', url: await remote(), token: 'wrong' },
      { kind: 'local', app: 'other', tools: [tools[0]!] }
    ])
    const warned = console.warn
    console.warn = () => {}
    try {
      expect((await box.specs()).map(spec => `${spec.app}.${spec.name}`)).toEqual(['other.demo_echo'])
    } finally {
      console.warn = warned
    }
  })
})
