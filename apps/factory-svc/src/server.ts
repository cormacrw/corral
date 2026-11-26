import { RUNNER_MAX_MESSAGE_BYTES } from '@corral/contracts'
import { appToolRoutes } from '@corral/app-tools'
import { mountStable } from '@corral/stable/http'
import { serve, type ServerType } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { createApp, type AppDeps } from './app.ts'
import { FACTORY_LINK_PATH } from '@corral/contracts/app-links'
import { reinsRoutes } from '@corral/reins-svc'
import { libraryRoutes } from '@corral/library-svc'
import { FACTORY_TOOLS_APP } from './factory-tools.ts'
import { reinsLinkRoutes } from './reins-link-routes.ts'

interface ListenerOptions {
  runnerToken?: string | undefined
  runnerOnly?: boolean | undefined
  joinUrl?: string | undefined
  stableLinked?: boolean | undefined
  // Reins runs standalone (CORRAL_REINS_URL), so this server doesn't serve /api/reins
  reinsLinked?: boolean | undefined
  // The MCP gateway runs on its own (apps/mcp-svc), so this server doesn't serve /mcp
  mcpLinked?: boolean | undefined
  // Library runs on its own (CORRAL_LIBRARY_URL), so this server doesn't serve /api/library
  libraryLinked?: boolean | undefined
  // The token every Corral app shares (CORRAL_STABLE_APP_TOKEN): other apps
  // call Factory's agent tools with it. Without one they're refused.
  appToken?: string | undefined
}

export interface RunningServer {
  url: string
  close(): Promise<void>
}

// Both listeners share the runner hub; the external listener never mounts the API (D25).
export function startServer(deps: AppDeps, options: ListenerOptions & { host: string, port: number }): Promise<RunningServer> {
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
export function createServerApp(deps: AppDeps, options: ListenerOptions = {}) {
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
  if (!options.runnerOnly) {
    // Factory's tools for any app's agent (D36), read once a call comes in
    root.route('/api/agent-tools', appToolRoutes(FACTORY_TOOLS_APP, () => deps.orchestrator.appTools, options.appToken))
    // The MCP gateway for agents outside Corral (D37), which checks its own tokens
    if (!options.mcpLinked) {
      root.all('/mcp', (context) => {
        if (!deps.gateway) throw new Error('The MCP gateway is not served by this server')
        return deps.gateway.handle(context.req.raw)
      })
    }
    // What standalone Reins asks of Factory about its conversations (D36)
    root.route(FACTORY_LINK_PATH, reinsLinkRoutes(() => deps.orchestrator.forReins, options.appToken))
    // Reins in this process unless it runs standalone (D36), as Stable is above
    if (!options.reinsLinked) {
      root.route('/', reinsRoutes(() => {
        if (!deps.reins) throw new Error('Reins is not embedded in this server')
        return deps.reins
      }, { appToken: options.appToken }))
    }
    // Library in this process unless it runs standalone (D38)
    if (!options.libraryLinked) {
      root.route('/', libraryRoutes(() => {
        if (!deps.library) throw new Error('Library is not embedded in this server')
        return deps.library
      }))
    }
    root.route('/', createApp(deps))
  }

  return { app: root, injectWebSocket }
}
