import type { ActiveRun, AppPeer, RunnerStatus } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { StableConnection, type AppChannel } from '@corral/stable-runner/connection'
import { Credentials } from '@corral/stable-runner/credential'
import { UpdateStatus } from '@corral/stable-runner/update-status'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startStable, type RunningStable } from './service.ts'

// The whole network in one process: the Stable service, an app attached over
// /apps, and runners dialling /runner, each over real sockets (D34)

const APP_TOKEN = 'app-secret'
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function stable(options: { runnerToken?: string, external?: boolean } = {}): Promise<RunningStable> {
  const running = await startStable({ host: '127.0.0.1', port: 0, runnerListen: options.external ? { host: '127.0.0.1', port: 0 } : undefined, runnerToken: options.runnerToken, appToken: APP_TOKEN, databaseUrl: undefined, joinUrl: 'http://stable.test:4200', repositoryUrl: undefined, buildSha: 'abc' })
  cleanups.push(() => running.stop())
  return running
}

// An app that records what Stable tells it
function app(url: string, name = 'docs', toolContract = 'docs-v1') {
  const heard = { messages: [] as { runnerId: string, message: unknown }[], connected: [] as { runnerId: string, activeRuns: ActiveRun[] }[], disconnected: [] as string[], status: null as RunnerStatus | null }
  const peer: AppPeer = {
    runnerConnected: async (runnerId, activeRuns) => {
      heard.connected.push({ runnerId, activeRuns })
    },
    runnerHeartbeat: () => {},
    runnerDisconnected: (runnerId) => {
      heard.disconnected.push(runnerId)
    },
    message: (runnerId, message) => {
      heard.messages.push({ runnerId, message })
    },
    status: (status) => {
      heard.status = status
    }
  }
  const client = new StableAppClient(url, { app: name, toolContract, token: APP_TOKEN, peer })
  client.start()
  cleanups.push(() => client.close())
  return { client, heard }
}

// A runner with one capability for `name`
async function runner(url: string, options: { runnerId?: string, name?: string, joinToken?: string, runnerToken?: string, app?: string, toolContract?: string, activeRuns?: ActiveRun[], dataDir?: string } = {}) {
  const dataDir = options.dataDir ?? await mkdtemp(join(tmpdir(), 'stable-runner-'))
  const received: unknown[] = []
  const connection = new StableConnection(new URL(url), { runnerId: options.runnerId ?? 'machine-1', name: options.name ?? 'gaming-pc' }, {
    capacity: async () => ({ slots: 3, runtimes: ['claude-code'], roles: ['indexer'] }),
    onStatus: () => {}
  }, await Credentials.load(dataDir, { joinToken: options.joinToken, runnerToken: options.runnerToken }), new UpdateStatus(dataDir, 'abc', false))
  const channel: AppChannel = connection.add({
    app: options.app ?? 'docs',
    toolContract: options.toolContract ?? 'docs-v1',
    activeRuns: () => options.activeRuns ?? [],
    onMessage: message => received.push(message)
  })
  connection.start()
  cleanups.push(() => connection.close())
  if (!options.dataDir) cleanups.push(() => rm(dataDir, { recursive: true, force: true }))
  return { connection, channel, received, dataDir }
}

describe('the Stable network', () => {
  it('routes an app\'s traffic to its code on a runner and back, after reconciling the runner', async () => {
    const s = await stable()
    const { client, heard } = app(s.urls[0]!)
    await client.ready()
    const r = await runner(s.urls[0]!, { activeRuns: [{ runId: 'run-9', leaseEpoch: 2 }] })

    await vi.waitFor(() => expect(r.channel.connected).toBe(true))
    // The app heard the runner's own runs before it took any work
    expect(heard.connected).toEqual([{ runnerId: 'machine-1', activeRuns: [{ runId: 'run-9', leaseEpoch: 2 }] }])
    await vi.waitFor(() => expect(heard.status?.runners).toEqual([expect.objectContaining({ id: 'machine-1', name: 'gaming-pc', online: true, slots: 3, roles: ['indexer'], apps: ['docs'], toolContractReason: null })]))

    expect(client.send('machine-1', { type: 'index', path: 'docs/' })).toBe(true)
    await vi.waitFor(() => expect(r.received).toEqual([{ type: 'index', path: 'docs/' }]))
    r.channel.send({ type: 'indexed', pages: 3 })
    await vi.waitFor(() => expect(heard.messages).toEqual([{ runnerId: 'machine-1', message: { type: 'indexed', pages: 3 } }]))
  })

  it('keeps apps apart on a shared runner, and counts their slots together', async () => {
    const s = await stable()
    const docs = app(s.urls[0]!, 'docs', 'docs-v1')
    const factory = app(s.urls[0]!, 'factory', 'factory-v1')
    await Promise.all([docs.client.ready(), factory.client.ready()])
    const r = await runner(s.urls[0]!)

    await vi.waitFor(() => expect(r.channel.connected).toBe(true))
    // This runner has no Factory code, so Factory sees why it can't use it
    await vi.waitFor(() => expect(factory.heard.status?.runners[0]?.toolContractReason).toMatch(/no code for this app/))
    expect(docs.heard.status?.runners[0]?.toolContractReason).toBeNull()

    docs.client.setInUse(new Map([['machine-1', 2]]))
    await vi.waitFor(() => expect(factory.heard.status?.runners[0]).toMatchObject({ slotsInUse: 2, slotsInUseElsewhere: 2 }))
    expect(factory.client.send('machine-1', { type: 'hello?' })).toBe(true)
    r.channel.send({ type: 'for docs only' })
    await vi.waitFor(() => expect(docs.heard.messages).toHaveLength(1))
    expect(factory.heard.messages).toEqual([])
    expect(r.received).toEqual([])
  })

  it('adds a machine with a one-time join token, which becomes its own credential', async () => {
    const s = await stable({ runnerToken: 'shared', external: true })
    const external = s.urls[1]!
    const issued = await (await fetch(`${s.urls[0]}/api/stable/join-tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'laptop' }) })).json() as { token: string, commands: { linux: string } }
    expect(issued.commands.linux).toContain(issued.token)
    expect(issued.commands.linux).toContain('http://stable.test:4200')

    const first = await runner(external, { joinToken: issued.token, name: 'laptop' })
    await vi.waitFor(() => expect(first.channel.connected).toBe(true))
    await vi.waitFor(async () => expect((await Credentials.load(first.dataDir, {})).enrolled).toBe(true))
    expect((await (await fetch(`${s.urls[0]}/api/stable/status`)).json() as RunnerStatus).runners).toEqual([expect.objectContaining({ name: 'laptop', online: true, enrolled: true })])

    // The token is spent: another machine can't use it
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(() => warn.mockRestore())
    const second = await runner(external, { runnerId: 'machine-2', joinToken: issued.token })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(second.channel.connected).toBe(false)

    // The first reconnects on its credential alone, and is refused once forgotten
    first.connection.close()
    await vi.waitFor(async () => expect((await (await fetch(`${s.urls[0]}/api/stable/status`)).json() as RunnerStatus).runners.find(r => r.id === 'machine-1')?.online).toBe(false))
    expect((await fetch(`${s.urls[0]}/api/stable/runners/machine-1`, { method: 'DELETE' })).status).toBe(204)
    const again = await runner(external, { dataDir: first.dataDir, name: 'laptop' })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(again.channel.connected).toBe(false)
  })

  it('refuses a forgotten machine even on the open internal listener', async () => {
    const s = await stable()
    const { token } = s.enrollment.issue('laptop')
    const first = await runner(s.urls[0]!, { joinToken: token })
    await vi.waitFor(async () => expect((await Credentials.load(first.dataDir, {})).enrolled).toBe(true))
    first.connection.close()
    await vi.waitFor(() => expect(s.hub.isOnline('machine-1')).toBe(false))
    s.hub.forget('machine-1')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(() => warn.mockRestore())
    const again = await runner(s.urls[0]!, { dataDir: first.dataDir })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(again.channel.connected).toBe(false)
  })

  it('refuses a runner without a credential on the external listener', async () => {
    const s = await stable({ external: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(() => warn.mockRestore())
    const r = await runner(s.urls[1]!)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(r.channel.connected).toBe(false)
    expect(s.hub.status().runners).toEqual([])
  })

  it('drains a runner on request, and tells an app that lost Stable that its runners are gone', async () => {
    const s = await stable()
    const { client, heard } = app(s.urls[0]!)
    await client.ready()
    const r = await runner(s.urls[0]!)
    await vi.waitFor(() => expect(heard.status?.runners[0]?.online).toBe(true))

    expect((await fetch(`${s.urls[0]}/api/stable/runners/machine-1/update`, { method: 'POST' })).status).toBe(200)
    await vi.waitFor(() => expect(r.connection.updateStatus.draining).toBe(true))
    await vi.waitFor(() => expect(heard.status?.runners[0]).toMatchObject({ draining: true, updateRequested: true }))

    await s.stop()
    await vi.waitFor(() => expect(heard.disconnected).toContain('machine-1'))
    expect(heard.status?.runners[0]?.online).toBe(false)
    expect(client.send('machine-1', {})).toBe(false)
  })

  it('lists every attached app\'s tools for the others, and forgets an app that leaves (D37)', async () => {
    const s = await stable()
    const reins = app(s.urls[0]!, 'reins', 'reins-v1')
    await reins.client.ready()
    const heard: string[][] = []
    reins.client.onTools(apps => heard.push(apps.map(entry => `${entry.app}@${entry.url}#${entry.catalogueHash}`)))
    const docs = app(s.urls[0]!, 'docs', 'docs-v1')
    // Said before the link is up: it goes once Stable welcomes the app
    docs.client.registerTools({ url: 'http://docs:4500', catalogueHash: 'h1' })
    await vi.waitFor(() => expect(reins.client.tools()).toEqual([{ app: 'docs', url: 'http://docs:4500', catalogueHash: 'h1' }]))
    docs.client.registerTools({ url: 'http://docs:4500', catalogueHash: 'h2' })
    await vi.waitFor(() => expect(heard.at(-1)).toEqual(['docs@http://docs:4500#h2']))
    // A late attacher hears the registry straight away
    const late = app(s.urls[0]!, 'late', 'late-v1')
    await vi.waitFor(() => expect(late.client.tools()).toEqual([expect.objectContaining({ app: 'docs', catalogueHash: 'h2' })]))
    docs.client.close()
    await vi.waitFor(() => expect(reins.client.tools()).toEqual([]))
  })

  it('holds what runners say for an app that is restarting, and hands it over first', async () => {
    const s = await stable()
    const first = app(s.urls[0]!)
    await first.client.ready()
    const r = await runner(s.urls[0]!, { activeRuns: [{ runId: 'run-1', leaseEpoch: 1 }] })
    await vi.waitFor(() => expect(r.channel.connected).toBe(true))
    first.client.close()
    await vi.waitFor(() => expect(first.client.connected).toBe(false))
    r.channel.send({ type: 'run.ended', runId: 'run-1' })
    await new Promise(resolve => setTimeout(resolve, 100))

    const second = app(s.urls[0]!)
    await vi.waitFor(() => expect(second.heard.messages).toEqual([{ runnerId: 'machine-1', message: { type: 'run.ended', runId: 'run-1' } }]))
    await vi.waitFor(() => expect(second.heard.connected.map(c => c.runnerId)).toEqual(['machine-1']))
  })
})
