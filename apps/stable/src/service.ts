import { serve, type ServerType } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { Enrollment, STABLE_MAX_MESSAGE_BYTES, StableHub } from '@corral/stable'
import { mountStable } from '@corral/stable/http'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { openDatabase, stableEnrollmentStorage } from '@corral/db'
import type { StableConfig } from './config.ts'

export interface RunningStable {
  hub: StableHub
  enrollment: Enrollment
  urls: string[]
  stop(): Promise<void>
}

// How often Stable looks for runners that went silent without closing
const SILENT_CHECK_MS = 15_000

// The Stable service (D34): every runner connects here, and every app
// attaches here to reach them
export async function startStable(config: StableConfig): Promise<RunningStable> {
  const database = config.databaseUrl ? await openDatabase({ driver: 'postgres', url: config.databaseUrl }) : null
  const enrollment = database ? await Enrollment.open(stableEnrollmentStorage(database.db)) : new Enrollment()
  const hub = new StableHub({ commit: config.buildSha, enroller: enrollment })
  const listeners = [
    { host: config.host, port: config.port, runnerOnly: false },
    ...(config.runnerListen ? [{ ...config.runnerListen, runnerOnly: true }] : [])
  ]
  const servers: ServerType[] = []
  const sockets: { clients: Set<{ terminate(): void }> }[] = []
  const urls: string[] = []
  for (const listener of listeners) {
    const root = new Hono()
    const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app: root })
    wss.options.maxPayload = STABLE_MAX_MESSAGE_BYTES
    sockets.push(wss)
    root.get('/api/health', context => context.json({ ok: true }))
    mountStable(root, upgradeWebSocket, {
      hub,
      enrollment,
      runnerToken: config.runnerToken,
      appToken: listener.runnerOnly ? undefined : config.appToken,
      runnerOnly: listener.runnerOnly,
      joinUrl: config.joinUrl,
      repositoryUrl: config.repositoryUrl
    })
    const url = await new Promise<string>((resolve, reject) => {
      const server = serve({ fetch: root.fetch, hostname: listener.host, port: listener.port }, (info: AddressInfo) => {
        resolve(`http://${info.address.includes(':') ? `[${info.address}]` : info.address}:${info.port}`)
      })
      server.once('error', reject)
      injectWebSocket(server)
      servers.push(server)
    })
    urls.push(url)
  }
  const silent = setInterval(() => hub.dropSilent(), SILENT_CHECK_MS)
  return {
    hub,
    enrollment,
    urls,
    stop: async () => {
      clearInterval(silent)
      hub.disconnect()
      // Apps' sockets too: an upgraded socket never ends on its own
      for (const wss of sockets) for (const client of wss.clients) client.terminate()
      await Promise.all(servers.map(server => new Promise<void>((resolve) => {
        server.close(() => resolve())
        if ('closeAllConnections' in server) (server as { closeAllConnections(): void }).closeAllConnections()
      })))
      await enrollment.settled()
      await database?.close()
    }
  }
}
