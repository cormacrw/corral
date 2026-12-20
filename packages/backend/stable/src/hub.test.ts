import { describe, expect, it, vi } from 'vitest'
import { Enrollment } from './enrollment.ts'
import { StableHub, type AppPeer } from './hub.ts'
import { STABLE_PROTOCOL_VERSION, type RunnerToStable, type StableToRunner } from '@corral/stable-protocol/protocol'
import type { RunnerStatus } from '@corral/stable-protocol/status'

function peer() {
  const heard = { messages: [] as unknown[], statuses: [] as RunnerStatus[], connected: [] as string[] }
  const reconciled = Promise.withResolvers<void>()
  const app: AppPeer = {
    runnerConnected: async (runnerId) => {
      heard.connected.push(runnerId)
      await reconciled.promise
    },
    runnerHeartbeat: () => {},
    runnerDisconnected: () => {},
    message: (_runnerId, message) => {
      heard.messages.push(message)
    },
    status: (status) => {
      heard.statuses.push(status)
    }
  }
  return { app, heard, reconcile: () => reconciled.resolve() }
}

function socket() {
  const sent: StableToRunner[] = []
  return { sent, socket: { send: (data: string) => sent.push(JSON.parse(data)), close: vi.fn() } }
}

const hello = (apps: Record<string, string>, runnerId = 'm1'): RunnerToStable => ({
  type: 'hello', protocol: STABLE_PROTOCOL_VERSION, runnerId, name: runnerId, commit: 'abc', slots: 4, runtimes: ['claude-code'], roles: ['x'],
  apps: Object.fromEntries(Object.entries(apps).map(([app, toolContract]) => [app, { toolContract, activeRuns: [] }]))
})

describe('StableHub', () => {
  it('keeps pauses across a drain, reconnect and a fresh hub, including private machines', async () => {
    const paused = new Set<string>()
    const storage = {
      load: async () => ({ machines: [], joinTokens: [] }), save: async () => {},
      pausedIds: async () => [...paused],
      setPaused: async (id: string, value: boolean) => {
        if (value) paused.add(id)
        else paused.delete(id)
      }
    }
    const open = async () => new StableHub({ commit: 'abc', enroller: await Enrollment.open(storage) })
    const connect = async (hub: StableHub) => {
      const peer = hub.connect(socket().socket, { kind: 'open' })
      await peer.onMessage(JSON.stringify(hello({})))
      return peer
    }
    const hub = await open()
    const peer = await connect(hub)
    expect(hub.status().runners[0]?.online).toBe(true)
    expect(hub.status().runners[0]?.host).toBeUndefined()
    await hub.pause('m1')
    expect(hub.drain('m1', true)).toMatchObject({ draining: true, paused: true })
    peer.onClose()
    await connect(hub)
    expect(hub.status().runners[0]).toMatchObject({ paused: true, draining: false })
    const fresh = await open()
    const again = await connect(fresh)
    expect(fresh.status().runners[0]).toMatchObject({ paused: true, enrolled: false })
    again.onClose()
    expect(await fresh.resume('m1')).toMatchObject({ paused: false, online: false })
    expect(paused.size).toBe(0)
  })

  it.for(['stored', 'in memory'] as const)('drops a forgotten machine\'s pause, so it takes work when it joins again (%s)', async (kind) => {
    const paused = new Set<string>()
    const storage = {
      load: async () => ({ machines: [], joinTokens: [] }), save: async () => {},
      pausedIds: async () => [...paused],
      setPaused: async (id: string, value: boolean) => {
        if (value) paused.add(id)
        else paused.delete(id)
      }
    }
    const open = async () => kind === 'stored' ? new StableHub({ enroller: await Enrollment.open(storage) }) : new StableHub()
    const connect = async (hub: StableHub) => {
      const peer = hub.connect(socket().socket, { kind: 'open' })
      await peer.onMessage(JSON.stringify(hello({})))
      return peer
    }
    const hub = await open()
    const peer = await connect(hub)
    await hub.pause('m1')
    peer.onClose()
    hub.forget('m1')
    expect(hub.status().runners).toEqual([])
    await connect(hub)
    expect(hub.status().runners[0]).toMatchObject({ online: true, paused: false })
    if (kind === 'in memory') return
    await vi.waitFor(() => expect(paused.size).toBe(0))
    const fresh = await open()
    await connect(fresh)
    expect(fresh.status().runners[0]).toMatchObject({ paused: false })
  })

  it('refreshes logins and host usage without reconnecting and tolerates malformed fields', async () => {
    const hub = new StableHub()
    const peer = hub.connect(socket().socket, { kind: 'open' })
    await peer.onMessage(JSON.stringify({ ...hello({}), host: { platform: 'linux', cpuCount: 'unknown' }, clis: false }))
    const clis = [{ id: 'codex', version: '1', signedIn: true }]
    await peer.onMessage(JSON.stringify({ type: 'runner.capacity', runtimes: ['codex'] }))
    // Only runner.capacity changes runtimes: a list in a heartbeat is ignored
    await peer.onMessage(JSON.stringify({ type: 'heartbeat', apps: {}, host: { diskFree: 12 }, clis, runtimes: ['claude-code'] }))
    expect(hub.status().runners[0]).toMatchObject({ online: true, host: { platform: 'linux', diskFree: 12 }, clis, runtimes: ['codex'] })
  })

  it('welcomes a runner only once every attached app has reconciled it', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const a = peer()
    hub.attach('docs', 'v1', a.app)
    const s = socket()
    const said = hub.connect(s.socket, { kind: 'open' }).onMessage(JSON.stringify(hello({ docs: 'v1' })))
    await vi.waitFor(() => expect(a.heard.connected).toEqual(['m1']))
    expect(s.sent).toEqual([])
    a.reconcile()
    await said
    expect(s.sent).toEqual([expect.objectContaining({ type: 'welcome', apps: { docs: { toolContractReason: null } } })])
  })

  it('publishes runtime changes to attached apps without reconciling again', async () => {
    const hub = new StableHub()
    const docs = peer()
    docs.reconcile()
    hub.attach('docs', 'v1', docs.app)
    const s = socket()
    const runner = hub.connect(s.socket, { kind: 'open' })
    await runner.onMessage(JSON.stringify(hello({ docs: 'v1' })))
    expect(s.sent[0]).toMatchObject({ type: 'welcome', runtimeUpdates: true })
    docs.heard.statuses.length = 0
    await runner.onMessage(JSON.stringify({ type: 'runner.capacity', runtimes: [] }))
    expect(hub.status().runners[0]).toMatchObject({ online: true, runtimes: [] })
    expect(docs.heard.statuses.at(-1)?.runners[0]?.runtimes).toEqual([])
    expect(docs.heard.connected).toEqual(['m1'])
  })

  it('drains a runner whose code for an app differs, and tells only that app why', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const docs = peer()
    const factory = peer()
    docs.reconcile()
    factory.reconcile()
    const docsSession = hub.attach('docs', 'v1', docs.app)
    const factorySession = hub.attach('factory', 'f2', factory.app)
    const s = socket()
    await hub.connect(s.socket, { kind: 'open' }).onMessage(JSON.stringify(hello({ docs: 'v1', factory: 'f1' })))
    expect(s.sent[0]).toMatchObject({ type: 'welcome', draining: true })
    expect(docsSession.status().runners[0]?.toolContractReason).toBeNull()
    expect(factorySession.status().runners[0]?.toolContractReason).toMatch(/differ/)
  })

  it('counts every app\'s slots on a runner', async () => {
    const hub = new StableHub()
    const docs = peer()
    const factory = peer()
    docs.reconcile()
    factory.reconcile()
    const d = hub.attach('docs', 'v1', docs.app)
    const f = hub.attach('factory', 'f1', factory.app)
    await hub.connect(socket().socket, { kind: 'open' }).onMessage(JSON.stringify(hello({ docs: 'v1', factory: 'f1' })))
    d.setInUse(new Map([['m1', 1]]))
    f.setInUse(new Map([['m1', 2]]))
    expect(f.status().runners[0]).toMatchObject({ slotsInUse: 3, slotsInUseElsewhere: 1 })
    expect(hub.status().runners[0]).toMatchObject({ slotsInUse: 3, slotsInUseElsewhere: 0, slotsInUseByApp: { factory: 2, docs: 1 } })
  })

  it('turns away another protocol with the version to update to', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const s = socket()
    await hub.connect(s.socket, { kind: 'open' }).onMessage(JSON.stringify({ type: 'hello', protocol: 5, runnerId: 'old', name: 'old', toolContract: 'x', activeRuns: [] }))
    expect(s.socket.close).toHaveBeenCalledWith(4000, JSON.stringify({ protocol: STABLE_PROTOCOL_VERSION, commit: 'abc' }))
    expect(hub.status().runners).toEqual([expect.objectContaining({ id: 'old', needsUpdate: true, online: false })])
  })
})

describe('Enrollment', () => {
  it('swaps a join token once for a credential that admits only its machine', () => {
    let now = 0
    const enrollment = new Enrollment(null, () => now)
    const { token } = enrollment.issue('laptop')
    expect(enrollment.check(token)).toEqual({ kind: 'join', token })
    const credential = enrollment.enroll(token, 'm1', 'laptop')!
    expect(enrollment.check(credential)).toEqual({ kind: 'machine', runnerId: 'm1' })
    expect(enrollment.enroll(token, 'm2', 'other')).toBeNull()
    enrollment.forget('m1')
    expect(enrollment.check(credential)).toBeNull()

    const late = enrollment.issue().token
    now += 61 * 60_000
    expect(enrollment.check(late)).toBeNull()
  })

  it('keeps a registry of attached apps\' tools, which an app\'s reattach or detach clears', () => {
    const hub = new StableHub({ commit: 'abc' })
    const heard: unknown[] = []
    hub.onTools(apps => heard.push(apps))
    const docs = hub.attach('docs', 'v1', peer().app)
    docs.registerTools({ url: 'http://docs:4500', catalogueHash: 'h1' })
    docs.registerTools({ url: 'http://docs:4500', catalogueHash: 'h1' })
    expect(hub.tools()).toEqual([{ app: 'docs', url: 'http://docs:4500', catalogueHash: 'h1' }])
    expect(heard).toHaveLength(1)
    // A restarted app says again where its tools are; until then it has none
    const again = hub.attach('docs', 'v1', peer().app)
    expect(hub.tools()).toEqual([])
    docs.registerTools({ url: 'http://stale:1', catalogueHash: 'old' })
    expect(hub.tools()).toEqual([])
    again.registerTools({ url: 'http://docs:4500', catalogueHash: 'h2' })
    again.detach()
    expect(hub.tools()).toEqual([])
    expect(heard).toEqual([[{ app: 'docs', url: 'http://docs:4500', catalogueHash: 'h1' }], [], [{ app: 'docs', url: 'http://docs:4500', catalogueHash: 'h2' }], []])
  })

  it('drains no runner for an app with no runner code', async () => {
    const hub = new StableHub({ commit: 'abc' })
    const docs = peer()
    docs.reconcile()
    hub.attach('docs', 'v1', docs.app)
    const s = socket()
    await hub.connect(s.socket, { kind: 'open' }).onMessage(JSON.stringify(hello({ docs: 'v1' })))
    const gateway = peer()
    gateway.reconcile()
    hub.attach('gateway', null, gateway.app)
    expect(hub.status().runners[0]).toMatchObject({ draining: false, toolContractReason: null })
    expect(s.sent.filter(m => m.type === 'runner.drain')).toEqual([])
  })
})
