import { DESIGN_APP } from '@corral/contracts'
import { DESIGN_READS_APP } from '@corral/contracts/app-links'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import { openDatabase } from '@corral/db'
import { LocalBlobStore } from '@corral/db/blob-store'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { StableAppClient } from '@corral/stable/client'
import { listenHttp } from '@corral/stable/service-runtime'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { join } from 'node:path'
import type { DesignConfig } from './config.ts'
import { Design, designRoutes } from './index.ts'

export interface RunningDesign {
  design: Design
  url: string
  stop(): Promise<void>
}

// Design on its own (D41): its API and sandboxed bundles for the web app,
// and its builds and GitHub reads on Stable's runners
export async function startDesign(config: DesignConfig): Promise<RunningDesign> {
  const database = await openDatabase({ driver: 'postgres', url: config.databaseUrl })
  const links: StableAppClient[] = []
  let design: Design | null = null
  try {
    design = new Design({ db: database.db, blobs: new LocalBlobStore(join(config.dataDir, 'blobs')), refreshMinutes: config.refreshMinutes, buildTimeoutSeconds: config.buildTimeoutSeconds })
    await design.init()
    const builds = new StableAppClient(config.stableUrl, { app: DESIGN_APP, toolContract: DESIGN_CONTRACT, token: config.appToken, peer: design.peer })
    const reads = new StableAppClient(config.stableUrl, { app: DESIGN_READS_APP, toolContract: AGENT_CONTRACT, token: config.appToken, peer: design.reads.peer })
    links.push(builds, reads)
    design.link(builds)
    design.reads.link(reads)
    builds.start()
    reads.start()
    design.start()

    const active = design
    const root = new Hono()
    root.onError((error, context) => {
      console.error('Design error', error)
      return context.json({ error: { code: 'internal' } }, 500)
    })
    root.get('/api/health', c => c.json({ ok: true, stable: builds.connected }))
    root.route('/', designRoutes(() => active))
    const listener = await listenHttp(serve, root, config.host, config.port)
    return {
      design: active,
      url: listener.url,
      stop: async () => {
        active.stop()
        for (const link of links) link.close()
        await listener.close()
        await database.close()
      }
    }
  } catch (error) {
    design?.stop()
    for (const link of links) link.close()
    await database.close().catch(() => {})
    throw error
  }
}
