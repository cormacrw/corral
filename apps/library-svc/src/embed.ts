import type { AppToolbox } from '@corral/app-tools'
import { LIBRARY_APP } from '@corral/contracts/app-links'
import type { Database } from '@corral/db'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { attachToStable, type EmbeddedApp, type StableAccess } from '@corral/stable/embed'
import { Library } from './library.ts'
import { libraryRoutes } from './routes.ts'

export interface LibraryEmbedContext {
  db: Database
  // The host's toolbox: Library's tools join it, so runs and Juno read it (D38)
  toolbox: AppToolbox
  stable: StableAccess
  // How often every source syncs; 0 syncs only on request
  syncMinutes: number
  now?: (() => Date) | undefined
}

export interface EmbeddedLibrary extends EmbeddedApp {
  library: Library
}

// Library inside another app's process (apps/demo-svc, Factory's tests)
export function embedLibrary(context: LibraryEmbedContext): EmbeddedLibrary {
  const library = new Library({ db: context.db, syncMinutes: context.syncMinutes, ...(context.now && { now: context.now }) })
  context.toolbox.add({ kind: 'local', app: LIBRARY_APP, tools: library.readTools, hooks: library.hooks })
  const link = attachToStable(context.stable, LIBRARY_APP, AGENT_CONTRACT, library.librarian)
  return {
    library,
    routes: libraryRoutes(() => library),
    async init() {
      await library.init()
      link?.start()
    },
    start: () => library.start(),
    stop() {
      library.stop()
      link?.close()
    }
  }
}
