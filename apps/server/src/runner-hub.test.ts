import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { RUNNER_PROTOCOL_VERSION, type RunnerMessage, type ServerMessage } from '@corral/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { RunnerDisconnected, RUNNER_STALE_MS, type RunnerHub } from './runner-hub.ts'
import type { RunningServer } from './server.ts'
import { toStable } from './fake-runner.ts'
import { createTestApp, type TestApp } from './test-app.ts'

// A fake runner over a real WebSocket against a real server
describe('runner connection', () => {
  let t: TestApp
  let server: RunningServer
  let hub: RunnerHub
  let socket: WebSocket | undefined

  beforeEach(async () => {
    t = await createTestApp('pglite', { listen: true })
    server = t.server!
    hub = t.runner
  })

  afterEach(async () => {
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      const closed = new Promise<void>(resolve => socket!.once('close', () => resolve()))
      socket.close()
      await closed
    }
    socket = undefined
    await t?.close()
  })

  it('drops a runner that stopped heartbeating without closing its socket', async () => {
    const connection = new WebSocket(`${server.url.replace('http', 'ws')}/runner`)
    socket = connection
    const closed = new Promise<number>(resolve => connection.once('close', resolve))
    const welcomed = new Promise<void>(resolve => connection.on('message', data => JSON.parse(String(data)).type === 'welcome' && resolve()))
    await new Promise(resolve => connection.once('open', resolve))
    connection.send(JSON.stringify(toStable({ type: 'hello', protocol: RUNNER_PROTOCOL_VERSION, commit: 'development', toolContract: AGENT_TOOL_CONTRACT, runnerId: 'silent', name: 'silent', activeRuns: [], slots: 1, runtimes: ['claude-code'], roles: ['developer'] })))
    await welcomed
    const job = hub.request({ kind: 'detect_clis' })
    const lastHeard = Date.parse(hub.status().runners[0]!.lastHeartbeatAt)

    hub.dropSilent(lastHeard + RUNNER_STALE_MS)
    expect(hub.isOnline('silent')).toBe(true)
    hub.dropSilent(lastHeard + RUNNER_STALE_MS + 1)
    expect(hub.isOnline('silent')).toBe(false)
    expect(hub.online).toBe(false)
    await expect(job).rejects.toBeInstanceOf(RunnerDisconnected)
    expect(await closed).toBe(4002)
  })

  async function connectRunner(onJob: (message: Extract<ServerMessage, { type: 'job.request' }>) => RunnerMessage) {
    const connection = new WebSocket(`${server.url.replace('http', 'ws')}/runner`)
    socket = connection
    const welcomed = new Promise<void>((resolve) => {
      connection.on('message', (data) => {
        const wire = JSON.parse(String(data)) as { type: string, message?: ServerMessage }
        if (wire.type === 'welcome') resolve()
        const message = wire.message
        if (wire.type === 'app' && message?.type === 'job.request') connection.send(JSON.stringify(toStable(onJob(message))))
      })
    })
    await new Promise(resolve => connection.once('open', resolve))
    connection.send(JSON.stringify(toStable({ type: 'hello', protocol: RUNNER_PROTOCOL_VERSION, commit: 'development', toolContract: AGENT_TOOL_CONTRACT, runnerId: 'r1', name: 'test-runner', activeRuns: [], slots: 1, runtimes: ['claude-code'], roles: ['developer'] })))
    await welcomed
    return connection
  }

  it('reports the runner offline before it connects', async () => {
    const res = await fetch(`${server.url}/api/runner`)
    expect(await res.json()).toMatchObject({ online: false })
    const clis = await fetch(`${server.url}/api/setup/clis`)
    expect(clis.status).toBe(503)
    expect(await clis.json()).toEqual({ error: { code: 'runner_offline' } })
  })

  it('round-trips a setup job and goes offline on disconnect', async () => {
    const socket = await connectRunner(message => ({
      type: 'job.result',
      jobId: message.jobId,
      ok: true,
      result: { kind: 'detect_clis', clis: [
        { id: 'claude', version: '2.1.312 (Claude Code)', signedIn: true },
        { id: 'codex', version: 'codex-cli 0.165.0', signedIn: false }
      ] }
    }))
    expect(await (await fetch(`${server.url}/api/runner`)).json()).toMatchObject({ online: true, name: 'test-runner' })

    const clis = await (await fetch(`${server.url}/api/setup/clis`)).json()
    expect(clis).toEqual([
      { id: 'claude', name: 'Claude Code', version: '2.1.312 (Claude Code)', signedIn: true },
      { id: 'codex', name: 'Codex CLI', version: 'codex-cli 0.165.0', signedIn: false }
    ])

    socket.close()
    // The server's close handler can run later under load; observe its state
    // instead of assuming the close handshake finishes within 100 ms.
    await vi.waitFor(() => expect(hub.online).toBe(false), { timeout: 5000 })
  })

  it('marks repos already used by a project, and read-only ones, as not selectable', async () => {
    const socket = await connectRunner(message => ({
      type: 'job.result',
      jobId: message.jobId,
      ok: true,
      result: {
        kind: 'list_repos',
        signedIn: true,
        repos: [
          { nameWithOwner: 'me/free', description: null, isPrivate: false, updatedAt: '2026-10-27T10:00:00Z', defaultBranch: 'main', canPush: true },
          { nameWithOwner: 'me/taken', description: null, isPrivate: true, updatedAt: '2026-10-27T10:00:00Z', defaultBranch: 'main', canPush: true },
          { nameWithOwner: 'them/readonly', description: null, isPrivate: false, updatedAt: '2026-10-27T10:00:00Z', defaultBranch: 'main', canPush: false }
        ]
      }
    }))
    await fetch(`${server.url}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Taken', prefix: 'TKN', repository: 'me/taken', defaultBranch: 'main' })
    })

    const list = await (await fetch(`${server.url}/api/setup/repos`)).json() as { repos: { nameWithOwner: string, selectable: boolean, reason: string | null }[] }
    expect(list.repos.map(r => [r.nameWithOwner, r.selectable, r.reason])).toEqual([
      ['me/free', true, null],
      ['me/taken', false, 'used_by_project'],
      ['them/readonly', false, 'read_only']
    ])
    socket.close()
  })
})
