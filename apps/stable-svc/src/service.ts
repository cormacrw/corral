import { serve } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { Enrollment, STABLE_MAX_MESSAGE_BYTES, StableHub } from '@corral/stable'
import { mountStable } from '@corral/stable/http'
import { listenHttp, type HttpListener } from '@corral/stable/service-runtime'
import { Hono } from 'hono'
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
  const listeners: HttpListener[] = []
  const sockets: { clients: Set<{ terminate(): void }>, close(): void }[] = []
  try {
    const enrollment = database ? await Enrollment.open(stableEnrollmentStorage(database.db)) : new Enrollment()
    const hub = new StableHub({ commit: config.buildSha, enroller: enrollment })
    const specs = [
      { host: config.host, port: config.port, runnerOnly: false },
      ...(config.runnerListen ? [{ ...config.runnerListen, runnerOnly: true }] : [])
    ]
    for (const spec of specs) {
      const root = new Hono()
      root.onError((error, context) => {
        console.error('Stable error', error)
        return context.json({ error: { code: 'internal' } }, 500)
      })
      const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app: root })
      wss.options.maxPayload = STABLE_MAX_MESSAGE_BYTES
      sockets.push(wss)
      root.get('/api/health', context => context.json({ ok: true }))
      mountStable(root, upgradeWebSocket, {
        hub,
        enrollment,
        runnerToken: config.runnerToken,
        appToken: spec.runnerOnly ? undefined : config.appToken,
        runnerOnly: spec.runnerOnly,
        joinUrl: config.joinUrl,
        repositoryUrl: config.repositoryUrl
      })
      const listener = await listenHttp(serve, root, spec.host, spec.port)
      injectWebSocket(listener.server)
      listeners.push(listener)
    }
    const silent = setInterval(() => hub.dropSilent(), SILENT_CHECK_MS)
    silent.unref()
    return {
      hub,
      enrollment,
      urls: listeners.map(l => l.url),
      stop: async () => {
        clearInterval(silent)
        hub.disconnect()
        // Apps' sockets too: an upgraded socket never ends on its own
        for (const wss of sockets) {
          for (const client of wss.clients) client.terminate()
          wss.close()
        }
        await Promise.all(listeners.map(l => l.close()))
        await enrollment.settled()
        await database?.close()
      }
    }
  } catch (error) {
    for (const wss of sockets) {
      for (const client of wss.clients) client.terminate()
      wss.close()
    }
    await Promise.all(listeners.map(l => l.close().catch(() => {})))
    await database?.close().catch(() => {})
    throw error
  }
}
