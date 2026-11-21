import { RUNNER_MAX_MESSAGE_BYTES } from '@corral/contracts'
import { mountStable } from '@corral/stable/http'
import { serve, type ServerType } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { createApp, type AppDeps } from './app.ts'

export interface RunningServer {
  url: string
  close(): Promise<void>
}

// Both listeners share the runner hub; the external listener never mounts the API (D25).
export function startServer(deps: AppDeps, options: { host: string, port: number, runnerToken?: string | undefined, runnerOnly?: boolean | undefined, joinUrl?: string | undefined, stableLinked?: boolean | undefined }): Promise<RunningServer> {
  const { app: root, injectWebSocket } = createServerApp(deps, options)

  return new Promise((resolve, reject) => {
    const server: ServerType = serve({ fetch: root.fetch, hostname: options.host, port: options.port }, (info: AddressInfo) => {
      resolve({
        url: `http://${info.address.includes(':') ? `[${info.address}]` : info.address}:${info.port}`,
        // close() alone waits for every connection, and the runner's upgraded
        // WebSocket never ends on its own, so it's closed first and the rest
        // are dropped (Docker stop, dev restarts)
        close: () => new Promise((done) => {
          deps.runner.disconnect()
          server.close(() => done())
          if ('closeAllConnections' in server) (server as { closeAllConnections(): void }).closeAllConnections()
        })
      })
    })
    server.once('error', reject)
    injectWebSocket(server)
  })
}

// Assemble the actual listener routes without binding a port, also used by the
// PM coverage check so WebSocket and future wrapper routes cannot escape it.
export function createServerApp(deps: AppDeps, options: { runnerToken?: string | undefined, runnerOnly?: boolean | undefined, joinUrl?: string | undefined, stableLinked?: boolean | undefined } = {}) {
  const root = new Hono()
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app: root })
  // @hono/node-ws builds the ws server without options; ws reads this on each upgrade
  wss.options.maxPayload = RUNNER_MAX_MESSAGE_BYTES

  // Stable runs in this process unless the server links to the service (D34):
  // the runner socket, /runner/version and /api/stable are mounted here
  if (!options.stableLinked) {
    const embedded = () => {
      const stable = deps.runner.embedded
      if (!stable) throw new Error('Stable is not embedded in this server')
      return stable
    }
    mountStable(root, upgradeWebSocket, {
      get hub() { return embedded().hub },
      get enrollment() { return embedded().enrollment },
      runnerToken: options.runnerToken,
      runnerOnly: options.runnerOnly,
      joinUrl: options.joinUrl
    })
  }
  if (!options.runnerOnly) root.route('/', createApp(deps))

  return { app: root, injectWebSocket }
}
