import { appToolRoutes, catalogueHash } from '@corral/app-tools'
import { LIBRARY_APP } from '@corral/contracts/app-links'
import { openDatabase } from '@corral/db'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { StableAppClient } from '@corral/stable/client'
import { listenHttp } from '@corral/stable/service-runtime'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { LibraryConfig } from './config.ts'
import { Library, libraryRoutes } from './index.ts'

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
  let stable: StableAppClient | null = null
  let library: Library | null = null
  try {
    library = new Library({ db: database.db, syncMinutes: config.syncMinutes, ...(config.runtime && { runtime: config.runtime }) })
    await library.init()
    stable = new StableAppClient(config.stableUrl, { app: LIBRARY_APP, toolContract: AGENT_CONTRACT, token: config.appToken, peer: library.librarian.peer })
    library.librarian.link(stable)
    // Only read tools are published for other apps and external MCP clients; curate tools stay internal to the librarian
    stable.registerTools({ url: config.url, catalogueHash: catalogueHash(LIBRARY_APP, library.readTools) })
    stable.start()
    library.start()

    const activeLibrary = library
    const activeStable = stable
    const root = new Hono()
    root.onError((error, context) => {
      console.error('Library error', error)
      return context.json({ error: { code: 'internal' } }, 500)
    })
    root.get('/api/health', c => c.json({ ok: true, stable: activeStable.connected }))
    root.route('/api/agent-tools', appToolRoutes(LIBRARY_APP, activeLibrary.readTools, config.appToken, activeLibrary.hooks))
    root.route('/', libraryRoutes(() => activeLibrary))
    const listener = await listenHttp(serve, root, config.host, config.port)
    return {
      library: activeLibrary,
      url: listener.url,
      stop: async () => {
        activeLibrary.stop()
        activeStable.close()
        await listener.close()
        await database.close()
      }
    }
  } catch (error) {
    library?.stop()
    stable?.close()
    await database.close().catch(() => {})
    throw error
  }
}
