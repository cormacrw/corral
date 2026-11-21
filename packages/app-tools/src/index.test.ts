import { serve } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppToolbox, appToolRoutes, defineTool } from './index.ts'
import { Hono } from 'hono'

const context = { conversationId: 'c1', projectId: null, actor: { kind: 'agent', role: 'pm' } }
const ran: unknown[] = []
const tools = [
  defineTool({ name: 'demo_echo', description: 'Echoes', input: z.object({ text: z.string() }), confirm: 'never', run: async input => input.text }),
  defineTool({ name: 'demo_wipe', description: 'Wipes', input: z.object({ what: z.string() }), confirm: 'always', summary: input => `Wipe ${input.what}`, run: async (input) => {
    ran.push(input)
    return 'wiped'
  } })
]

const servers: { close(): void }[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  ran.length = 0
})

async function remote(token = 'secret'): Promise<string> {
  const root = new Hono().route('/api/agent-tools', appToolRoutes('demo', tools, token))
  return new Promise((resolve) => {
    const server = serve({ fetch: root.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => resolve(`http://127.0.0.1:${info.port}`))
    servers.push(server)
  })
}

describe('app tools', () => {
  it('lists another app\'s tools as JSON Schema and calls them over HTTP', async () => {
    const box = new AppToolbox([{ kind: 'remote', app: 'demo', url: await remote(), token: 'secret' }])
    expect(await box.specs()).toEqual([
      expect.objectContaining({ app: 'demo', name: 'demo_echo', confirm: 'never', inputSchema: expect.objectContaining({ type: 'object', required: ['text'] }) }),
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
