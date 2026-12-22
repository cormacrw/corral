import { DESIGN_APP } from '@corral/contracts'
import { DESIGN_LINK_PATH, DESIGN_READS_APP, factoryDesignersOverHttp, reinsOverHttp } from '@corral/contracts/app-links'
import { openDatabase } from '@corral/db'
import { LocalBlobStore } from '@corral/db/blob-store'
import type { AppPeer } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { listenHttp } from '@corral/stable/service-runtime'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { join } from 'node:path'
import type { DesignConfig } from './config.ts'
import { Design } from './design.ts'
import { designLinkRoutes, designRoutes } from './routes.ts'
import { stableApps } from './stable-apps.ts'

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
    design = new Design({ db: database.db, blobs: new LocalBlobStore(join(config.dataDir, 'blobs')), refreshMinutes: config.refreshMinutes, buildTimeoutSeconds: config.buildTimeoutSeconds, factory: config.factoryUrl ? factoryDesignersOverHttp(config.factoryUrl, config.appToken) : undefined, reins: config.reinsUrl ? reinsOverHttp(config.reinsUrl, config.appToken) : undefined })
    await design.init()
    const peers: Record<string, { peer: AppPeer, link(session: StableAppClient): unknown }> = { [DESIGN_APP]: design, [DESIGN_READS_APP]: design.reads }
    for (const { app, toolContract } of stableApps(config)) {
      const link = new StableAppClient(config.stableUrl, { app, toolContract, token: config.appToken, peer: peers[app]!.peer })
      peers[app]!.link(link)
      links.push(link)
      link.start()
    }
    design.start()

    const active = design
    const root = new Hono()
    root.onError((error, context) => {
      console.error('Design error', error)
      return context.json({ error: { code: 'internal' } }, 500)
    })
    root.get('/api/health', c => c.json({ ok: true, stable: links.every(link => link.connected), builds: config.builds }))
    root.route(DESIGN_LINK_PATH, designLinkRoutes(() => active.designLink, config.appToken))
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
