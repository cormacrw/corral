import { RUNNER_HEARTBEAT_MS, STABLE_PROTOCOL_VERSION as RUNNER_PROTOCOL_VERSION, type RunnerToStable, type StableToRunner } from '@corral/stable-protocol/protocol'
import type { RunnerCapacity } from '@corral/stable-protocol/status'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type ServerOptions, type WebSocket } from 'ws'
import { StableConnection, type AppChannel } from './connection.ts'
import { Credentials } from './credential.ts'
import { UpdateStatus } from './update-status.ts'

describe('runner update status on the wire', () => {
  let dataDir: string
  let server: WebSocketServer
  let connection: StableConnection
  let channel: AppChannel
  let tokens: { joinToken?: string, runnerToken?: string } = {}
  const headers: (string | undefined)[] = []
  let active: { runId: string, leaseEpoch: number }[] = []
  let finishingCount: number | undefined
  const received: RunnerToStable[] = []
  const signedIn = async (): Promise<RunnerCapacity> => ({ slots: 2, runtimes: ['codex'], roles: ['developer'] })
  let capacity = signedIn
  let details: (() => Promise<Pick<RunnerCapacity, 'host' | 'clis'>>) | undefined
  let serverOptions: ServerOptions = {}
  afterEach(async () => {
    capacity = signedIn
    details = undefined
    serverOptions = {}
    connection?.close()
    server?.clients.forEach(s => s.terminate())
    if (server) await new Promise<void>(resolve => server.close(() => resolve()))
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
    received.length = 0
    headers.length = 0
    tokens = {}
    active = []
    finishingCount = undefined
  })

  async function start(autoUpdate: boolean, handler: (socket: WebSocket, hello: Extract<RunnerToStable, { type: 'hello' }>) => void, keepDataDir = false) {
    if (!keepDataDir) dataDir = await mkdtemp(join(tmpdir(), 'corral-update-'))
    server = new WebSocketServer({ port: 0, host: '127.0.0.1', ...serverOptions })
    await new Promise(resolve => server.once('listening', resolve))
    const address = server.address()
    if (typeof address === 'string' || !address) throw new Error('No port')
    server.on('connection', (socket, request) => socket.on('message', (raw) => {
      if (!headers.length || headers.at(-1) !== request.headers.authorization) headers.push(request.headers.authorization)
      const message = JSON.parse(String(raw)) as RunnerToStable
      received.push(message)
      if (message.type === 'hello') handler(socket, message)
    }))
    connection = new StableConnection(new URL(`http://127.0.0.1:${address.port}`), { runnerId: 'r1', name: 'runner' }, {
      capacity: () => capacity(),
      details: () => details ? details() : Promise.resolve({}),
      onStatus: () => {}
    }, await Credentials.load(dataDir, tokens), new UpdateStatus(dataDir, 'old', autoUpdate))
    channel = connection.add({
      app: 'test',
      toolContract: 'tools-v1',
      activeRuns: () => finishingCount === undefined ? active : [...active, ...Array.from({ length: finishingCount }, (_, i) => ({ runId: `finishing-${i}`, leaseEpoch: 1 }))],
      onMessage: (message) => {
        const m = message as { type: string, job?: { runId: string, leaseEpoch: number } }
        if (m.type === 'run.assign' && m.job) active.push({ runId: m.job.runId, leaseEpoch: m.job.leaseEpoch })
      }
    })
    connection.start()
  }

  async function status() {
    return JSON.parse(await readFile(join(dataDir, 'update-status.json'), 'utf8'))
  }

  it('advertises each app\'s contract and runs in hello', async () => {
    active = [{ runId: 'run-1', leaseEpoch: 3 }]
    await start(false, socket => socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'old', draining: false, updateRequested: false })))
    await vi.waitFor(() => expect(received.find(m => m.type === 'hello')).toMatchObject({ apps: { test: { toolContract: 'tools-v1', activeRuns: [{ runId: 'run-1', leaseEpoch: 3 }] } } }), { timeout: 5000 })
  })

  it('joins with a join token once, then presents the credential Stable issued', async () => {
    tokens = { joinToken: 'join_abc', runnerToken: 'shared' }
    await start(false, socket => socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'old', draining: false, updateRequested: false, apps: {}, credential: 'machine_xyz' } satisfies StableToRunner)))
    await vi.waitFor(async () => expect((await readFile(join(dataDir, 'stable-credential'), 'utf8')).trim()).toBe('machine_xyz'), { timeout: 5000 })
    server.clients.forEach(s => s.close())
    await vi.waitFor(() => expect(headers).toEqual(['Bearer join_abc', 'Bearer machine_xyz']), { timeout: 4000 })
    // A restarted runner keeps it
    expect((await Credentials.load(dataDir, { joinToken: 'join_abc' })).token()).toBe('machine_xyz')
  })

  it('hands each app only its own messages', async () => {
    await start(false, (socket) => {
      socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'old', draining: false, updateRequested: false }))
      socket.send(JSON.stringify({ type: 'app', app: 'other', message: { type: 'run.assign', job: { runId: 'not-mine', leaseEpoch: 1 } } }))
      socket.send(JSON.stringify({ type: 'app', app: 'test', message: { type: 'run.assign', job: { runId: 'mine', leaseEpoch: 1 } } }))
    })
    await vi.waitFor(() => expect(active).toEqual([{ runId: 'mine', leaseEpoch: 1 }]), { timeout: 5000 })
  })

  it('leaves the drain to the host updater when the server asks, with auto-update off', async () => {
    await start(false, socket => socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'new', draining: true, updateRequested: false, apps: { test: { toolContractReason: 'Tools differ' } } })))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ commit: 'old', serverCommit: 'new', behind: true, draining: true }), { timeout: 5000 })
  })

  it('asks the host updater after a protocol refusal, with auto-update off', async () => {
    await start(false, socket => socket.close(4000, JSON.stringify({ protocol: RUNNER_PROTOCOL_VERSION + 1, commit: 'new' })))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ commit: 'old', serverCommit: 'new', behind: true, draining: true }), { timeout: 5000 })
  })

  it('leaves a failed update for a human after a protocol refusal', async () => {
    await start(false, socket => socket.close(4000, JSON.stringify({ protocol: RUNNER_PROTOCOL_VERSION + 1, commit: 'new' })))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ serverCommit: 'new', draining: true }), { timeout: 5000 })
    await writeFile(join(dataDir, 'updater-result.json'), JSON.stringify({ target: 'new', state: 'failed', error: 'Build failed', attempt: '1' }))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ updateState: 'failed', updateError: 'Build failed', draining: false }), { timeout: 3000 })
    connection.updateStatus!.refused('new')
    expect(connection.updateStatus!.draining).toBe(false)
  })

  it('releases a failed host build drain and reports the failure without stopping live work', async () => {
    active = [{ runId: 'run-1', leaseEpoch: 1 }]
    await start(true, socket => socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'new', draining: true, updateRequested: true, apps: {} } satisfies StableToRunner)))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ draining: true }), { timeout: 5000 })
    await writeFile(join(dataDir, 'updater-result.json'), JSON.stringify({ target: 'new', state: 'failed', error: 'Image build failed', attempt: '1' }))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ draining: false, updateRequested: false, updateState: 'failed', activeRunCount: 1 }), { timeout: 2500 })
    expect(active).toHaveLength(1)
    await vi.waitFor(() => expect(received).toContainEqual(expect.objectContaining({ type: 'runner.update-status', draining: false, updateError: 'Image build failed' })), { timeout: 5000 })
    // Even a retry that fails before polling observes 'building' must release drain.
    server.clients.forEach(socket => socket.send(JSON.stringify({ type: 'runner.drain', updateRequested: true } satisfies StableToRunner)))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ draining: true }), { timeout: 5000 })
    await writeFile(join(dataDir, 'updater-result.json'), JSON.stringify({ target: 'new', state: 'failed', error: 'Image build failed', attempt: '2' }))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ draining: false, updateRequested: false, updateState: 'failed' }), { timeout: 2500 })
  })

  it('logs malformed server messages and dispatches only valid traffic', async () => {
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await start(false, (socket) => {
        for (const raw of ['null', '{', JSON.stringify({ type: 'run.assign', job: {} }), JSON.stringify({ type: 'welcome', commit: 42 })]) socket.send(raw)
        socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'valid', draining: false, updateRequested: false }))
      })
      await vi.waitFor(async () => expect(await status()).toMatchObject({ serverCommit: 'valid', activeRunCount: 0 }), { timeout: 5000 })
      // Each bad message is logged once; the bad run.assign never became a run
      expect(warnings).toHaveBeenCalledTimes(4)
      expect(active).toEqual([])
    } finally {
      warnings.mockRestore()
    }
  })

  it('learns the server commit even when refused before welcome', async () => {
    await start(false, (socket, hello) => {
      expect(hello.protocol).toBe(RUNNER_PROTOCOL_VERSION)
      socket.close(4000, JSON.stringify({ protocol: RUNNER_PROTOCOL_VERSION + 1, commit: 'new' }))
    })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ commit: 'old', serverCommit: 'new', behind: true, idle: true, activeRunCount: 0 }), { timeout: 5000 })
  })

  it.each([false, true])('compares welcome and drains only with auto update = %s, preserving live work until it ends', async (autoUpdate) => {
    active = [{ runId: 'run-1', leaseEpoch: 1 }]
    let peer: WebSocket | undefined
    await start(autoUpdate, (socket) => {
      peer = socket
      // A local status write must not stand in for server receipt of a frame.
      socket.pause()
      socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'new', draining: false, updateRequested: false, apps: {} } satisfies StableToRunner))
    })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ behind: true, draining: autoUpdate, activeRunCount: 1, idle: false, updateRequested: false }), { timeout: 5000 })
    expect(received.find(m => m.type === 'hello')).toMatchObject({ commit: 'old', autoUpdate })
    expect(received.some(m => m.type === 'runner.draining')).toBe(false)
    active = []
    channel.send({ type: 'run.ended', runId: 'run-1', leaseEpoch: 1, exit: { kind: 'exited', code: 0 }, headSha: null })
    peer!.resume()
    // Frames arrive in order. Receiving run.ended guarantees any earlier
    // drain notification has arrived before we assert its presence or absence.
    await vi.waitFor(() => expect(received.some(m => m.type === 'app' && (m.message as { type: string }).type === 'run.ended')).toBe(true), { timeout: 5000 })
    expect(received.filter(m => m.type === 'runner.draining')).toEqual(autoUpdate ? [{ type: 'runner.draining', updateRequested: false }] : [])
    await connection.refreshUpdateStatus()
    expect(await status()).toMatchObject({ behind: true, draining: autoUpdate, idle: true })
  })

  it('stays busy while a completed process is still preparing its terminal report', async () => {
    finishingCount = 1
    await start(false, socket => socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'new', draining: true, updateRequested: true, apps: {} } satisfies StableToRunner)))
    await vi.waitFor(async () => expect(await status()).toMatchObject({ draining: true, updateRequested: true, activeRunCount: 1, idle: false }), { timeout: 5000 })
    // The heartbeat snapshot has no running process, but the manager still owns the report.
    expect(active).toEqual([])
    finishingCount = 0
    await connection.refreshUpdateStatus()
    expect(await status()).toMatchObject({ activeRunCount: 0, idle: true })
  })

  it('records server-requested drain, preserves it on reconnect, and starts clear after restart', async () => {
    active = [{ runId: 'run-1', leaseEpoch: 1 }]
    await start(false, (socket) => {
      socket.send(JSON.stringify({ type: 'welcome', runnerId: 'r1', commit: 'new', draining: false, updateRequested: false, apps: {} } satisfies StableToRunner))
      socket.send(JSON.stringify({ type: 'runner.drain', updateRequested: true } satisfies StableToRunner))
    })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ draining: true, updateRequested: true, idle: false }), { timeout: 5000 })
    server.clients.forEach(s => s.close())
    await vi.waitFor(() => expect(received.filter(m => m.type === 'hello')).toHaveLength(2), { timeout: 4000 })
    expect(received.filter(m => m.type === 'hello')[1]).toMatchObject({ draining: true, updateRequested: true })
    active = []
    await connection.refreshUpdateStatus()
    expect(await status()).toMatchObject({ idle: true, activeRunCount: 0, updateRequested: true })
    connection.close()
    const restarted = new UpdateStatus(dataDir, 'new', true)
    restarted.server('new')
    await restarted.write(0)
    expect(await status()).toMatchObject({ behind: false, draining: false, updateRequested: false, idle: true })
  })

  it('survives a disk that refuses the status file, and writes again once it can', async () => {
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      dataDir = await mkdtemp(join(tmpdir(), 'corral-update-'))
      const updates = new UpdateStatus(dataDir, 'old', false)
      // A folder in the way makes the write fail, as a full disk would
      await mkdir(join(dataDir, 'update-status.json.tmp'))
      await updates.write(1)
      await updates.write(2)
      expect(warnings).toHaveBeenCalledTimes(1)

      await rm(join(dataDir, 'update-status.json.tmp'), { recursive: true })
      await updates.write(3)
      expect(await status()).toMatchObject({ activeRunCount: 3 })
    } finally {
      warnings.mockRestore()
    }
  })

  it('lands the last state when writes come while one is under way', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'corral-update-'))
    const updates = new UpdateStatus(dataDir, 'old', false)
    await Promise.all([updates.write(1), updates.write(2), updates.write(0), updates.write(5)])
    expect(await status()).toMatchObject({ activeRunCount: 5, idle: false })
  })

  const WELCOME = { type: 'welcome', runnerId: 'r1', commit: 'old', draining: false, updateRequested: false, apps: {} } satisfies StableToRunner
  const EVENTS = { type: 'run.events', runId: 'run-1', leaseEpoch: 1, events: [] }

  it('reports nothing as sent between the socket opening and its hello', async () => {
    const detected = Promise.withResolvers<RunnerCapacity>()
    capacity = () => detected.promise
    await start(false, () => {})
    await vi.waitFor(() => expect(server.clients.size).toBe(1), { timeout: 5000 })
    await vi.waitFor(() => expect([...server.clients][0]!.readyState).toBe(1), { timeout: 5000 })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(connection.connected).toBe(false)
    expect(channel.send({ type: 'job.result', jobId: 'j1', ok: true, result: { kind: 'detect_clis', clis: [] } })).toBe(false)

    detected.resolve({ slots: 2, runtimes: ['codex'], roles: ['developer'] })
    await vi.waitFor(() => expect(received.map(m => m.type)).toEqual(['hello']), { timeout: 5000 })
  })

  it('survives the socket closing while the hello is being prepared', async () => {
    const detected = Promise.withResolvers<RunnerCapacity>()
    capacity = () => detected.promise
    await start(false, () => {})
    await vi.waitFor(() => expect(server.clients.size).toBe(1), { timeout: 5000 })
    connection.close()
    detected.resolve({ slots: 2, runtimes: ['codex'], roles: ['developer'] })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(received).toEqual([])
  })

  it('holds run traffic until welcome, so a replay stays in order', async () => {
    let peer: WebSocket | undefined
    await start(false, socket => (peer = socket))
    await vi.waitFor(() => expect(received.some(m => m.type === 'hello')).toBe(true), { timeout: 5000 })
    expect(channel.send(EVENTS)).toBe(false)

    peer!.send(JSON.stringify(WELCOME))
    await vi.waitFor(() => expect(channel.send(EVENTS)).toBe(true), { timeout: 5000 })
    await vi.waitFor(() => expect(received.some(m => m.type === 'app' && (m.message as { type: string }).type === 'run.events')).toBe(true), { timeout: 5000 })
  })

  it.each([4000, 4001, 4003])('waits at least 15 s after a refusal with code %i, even though the socket opened', async (code) => {
    const delays = vi.spyOn(globalThis, 'setTimeout')
    try {
      await start(false, socket => socket.close(code, 'Refused'))
      await vi.waitFor(() => expect(delays.mock.calls.some(([, ms]) => (ms ?? 0) >= 15_000)).toBe(true), { timeout: 5000 })
      expect(received.filter(m => m.type === 'hello')).toHaveLength(1)
    } finally {
      delays.mockRestore()
    }
  })

  it('keeps backing off while sockets open and close without a welcome', async () => {
    // The top of the jitter range: each wait is the whole backoff
    const jitter = vi.spyOn(Math, 'random').mockReturnValue(1)
    const delays = vi.spyOn(globalThis, 'setTimeout')
    try {
      await start(false, socket => socket.close(1011))
      await vi.waitFor(() => expect(received.filter(m => m.type === 'hello').length).toBeGreaterThanOrEqual(3), { timeout: 6000 })
      connection.close()
      expect(delays.mock.calls.flatMap(([, ms]) => ms === 1000 || ms === 2000 ? [ms] : [])).toEqual([1000, 2000])
    } finally {
      delays.mockRestore()
      jitter.mockRestore()
    }
  })

  it('reports changed runtimes once and starts again from each hello', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      let runtimes = ['codex']
      capacity = async () => ({ ...await signedIn(), runtimes })
      const changes = () => received.filter(m => m.type === 'runner.capacity')
      await start(false, socket => socket.send(JSON.stringify({ ...WELCOME, runtimeUpdates: true })))
      await vi.waitFor(() => expect(connection.connected).toBe(true))
      runtimes = ['codex', 'claude-code']
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(changes()).toEqual([{ type: 'runner.capacity', runtimes }]))
      runtimes = ['claude-code', 'codex']
      await vi.advanceTimersByTimeAsync(60_000)
      runtimes = ['codex']
      server.clients.forEach(socket => socket.close())
      await vi.waitFor(() => {
        expect(received.filter(m => m.type === 'hello').map(m => m.runtimes)).toEqual([['codex'], ['codex']])
        expect(connection.connected).toBe(true)
      }, { timeout: 4000 })
      expect(changes()).toHaveLength(1)
      connection.reportRuntimes(['codex', 'claude-code'])
      await vi.waitFor(() => expect(changes()).toHaveLength(2))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps heartbeats flowing during detection and ignores a result from a previous socket', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await start(false, socket => socket.send(JSON.stringify({ ...WELCOME, runtimeUpdates: true })))
      await vi.waitFor(() => expect(connection.connected).toBe(true))
      const pending = Promise.withResolvers<RunnerCapacity>()
      capacity = () => pending.promise
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(received.filter(m => m.type === 'heartbeat')).toHaveLength(2))
      capacity = signedIn
      server.clients.forEach(socket => socket.close())
      await vi.waitFor(() => {
        expect(received.filter(m => m.type === 'hello')).toHaveLength(2)
        expect(connection.connected).toBe(true)
      }, { timeout: 4000 })
      pending.resolve({ ...await signedIn(), runtimes: [] })
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
      await vi.waitFor(() => expect(received.filter(m => m.type === 'heartbeat')).toHaveLength(3))
      expect(received.some(m => m.type === 'runner.capacity')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('terminates a socket whose server stopped answering, and reconnects', async () => {
    let closed: Promise<unknown> | undefined
    serverOptions = { autoPong: false }
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await start(false, socket => socket.send(JSON.stringify(WELCOME)))
      await vi.waitFor(() => expect(connection.connected).toBe(true), { timeout: 5000 })
      const peer = [...server.clients][0]!
      closed = new Promise(resolve => peer.once('close', resolve))
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
      expect(connection.connected).toBe(true)
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
    } finally {
      vi.useRealTimers()
    }
    await closed
    await vi.waitFor(() => expect(received.filter(m => m.type === 'hello')).toHaveLength(2), { timeout: 4000 })
  })

  it('refreshes host usage and CLI versions in heartbeats without running a CLI check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      let checks = 0
      capacity = async () => {
        checks++
        return { ...await signedIn(), host: { platform: 'linux', diskFree: 50 } }
      }
      await start(false, socket => socket.send(JSON.stringify(WELCOME)))
      await vi.waitFor(() => expect(connection.connected).toBe(true))
      const clis = [{ id: 'codex' as const, signedIn: false, version: '2' }]
      details = async () => ({ clis, host: { diskFree: 100 } })
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
      await vi.waitFor(() => expect(received).toContainEqual(expect.objectContaining({ type: 'heartbeat', host: { diskFree: 50 } })))
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
      await vi.waitFor(() => expect(received).toContainEqual(expect.objectContaining({ type: 'heartbeat', clis, host: { diskFree: 100 } })))
      expect(received.filter(m => m.type === 'hello')).toHaveLength(1)
      expect(checks).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves runtimes to runner.capacity, so a heartbeat cannot restore an older list', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await start(false, socket => socket.send(JSON.stringify({ ...WELCOME, runtimeUpdates: true })))
      await vi.waitFor(() => expect(connection.connected).toBe(true))
      connection.reportRuntimes([])
      await vi.waitFor(() => expect(received).toContainEqual({ type: 'runner.capacity', runtimes: [] }))
      await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
      await vi.waitFor(() => expect(received.some(m => m.type === 'heartbeat')).toBe(true))
      const after = received.slice(received.findIndex(m => m.type === 'runner.capacity') + 1)
      expect(after.filter(m => 'runtimes' in m)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a quiet socket whose server answers its pings', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await start(false, socket => socket.send(JSON.stringify(WELCOME)))
      await vi.waitFor(() => expect(connection.connected).toBe(true), { timeout: 5000 })
      for (let beat = 0; beat < 4; beat++) {
        await vi.advanceTimersByTimeAsync(RUNNER_HEARTBEAT_MS)
        await new Promise(resolve => setImmediate(resolve))
        await vi.waitFor(() => expect(received.filter(m => m.type === 'heartbeat')).toHaveLength(beat + 1), { timeout: 5000 })
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    } finally {
      vi.useRealTimers()
    }
    expect(connection.connected).toBe(true)
    expect(received.filter(m => m.type === 'hello')).toHaveLength(1)
  })
})
