import { appToolRoutes, catalogueHash } from '@corral/app-tools'
import { openDatabase } from '@corral/db'
import { LIBRARY_APP } from '@corral/contracts/app-links'
import { Library, libraryRoutes } from '@corral/library'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { StableAppClient } from '@corral/stable/client'
import { serve, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import type { LibraryConfig } from './config.ts'

export interface RunningLibrary {
  library: Library
  url: string
  stop(): Promise<void>
}

// Library on its own (D38, docs/library.md): its API for the web app, its
// tools for every app's agents, registered with Stable's registry (D37), and
// the librarian's turns on Stable's runners
export async function startLibrary(config: LibraryConfig): Promise<RunningLibrary> {
  const database = await openDatabase({ driver: 'postgres', url: config.databaseUrl })
  const library = new Library({ db: database.db, syncMinutes: config.syncMinutes, ...(config.runtime && { runtime: config.runtime }) })
  await library.init()
  const stable = new StableAppClient(config.stableUrl, { app: LIBRARY_APP, toolContract: AGENT_CONTRACT, token: config.appToken, peer: library.librarian.peer })
  library.librarian.link(stable)
  stable.registerTools({ url: config.url, catalogueHash: catalogueHash(LIBRARY_APP, library.tools) })
  stable.start()
  library.start()

  const root = new Hono()
  root.get('/api/health', c => c.json({ ok: true, stable: stable.connected }))
  root.route('/api/agent-tools', appToolRoutes(LIBRARY_APP, library.tools, config.appToken, library.hooks))
  root.route('/', libraryRoutes(() => library))
  let server!: ServerType
  const url = await new Promise<string>((resolve, reject) => {
    server = serve({ fetch: root.fetch, hostname: config.host, port: config.port }, (info: AddressInfo) => {
      resolve(`http://${info.address.includes(':') ? `[${info.address}]` : info.address}:${info.port}`)
    })
    server.once('error', reject)
  })
  return {
    library,
    url,
    stop: async () => {
      library.stop()
      stable.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        if ('closeAllConnections' in server) (server as { closeAllConnections(): void }).closeAllConnections()
      })
      await database.close()
    }
  }
}
