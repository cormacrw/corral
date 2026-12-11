import { AppToolbox } from '@corral/app-tools'
import { factoryOverHttp, REINS_APP } from '@corral/contracts/app-links'
import type { Actor } from '@corral/core'
import { openDatabase, schema, type Database } from '@corral/db'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { StableAppClient } from '@corral/stable/client'
import { listenHttp } from '@corral/stable/service-runtime'
import { serve } from '@hono/node-server'
import { asc, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { ReinsConfig } from './config.ts'
import { ReinsEventBus } from './events.ts'
import { Reins } from './reins.ts'
import { reinsRoutes } from './routes.ts'

export interface RunningReins {
  reins: Reins
  url: string
  stop(): Promise<void>
}

// Same advisory lock key used for first-boot singleton owner creation
const OWNER_LOCK = 4_217_002

// Who web requests act as: Corral's one human (D1), whom Factory created on
// its first start. Reins makes them if it starts first.
async function owner(db: Database): Promise<Actor> {
  const [existing] = await db.select().from(schema.users).orderBy(asc(schema.users.createdAt)).limit(1)
  if (existing) return { kind: 'human', userId: existing.id }
  const user = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${OWNER_LOCK})`)
    const [found] = await tx.select().from(schema.users).orderBy(asc(schema.users.createdAt)).limit(1)
    return found ?? (await tx.insert(schema.users).values({ name: 'Owner' }).returning())[0]!
  })
  return { kind: 'human', userId: user.id }
}

// Reins on its own (D36, docs/reins.md): its API for the web app and other
// apps, attached to Stable as app `reins`, with Factory reached over HTTP.
export async function startReins(config: ReinsConfig): Promise<RunningReins> {
  const database = await openDatabase({ driver: 'postgres', url: config.databaseUrl })
  let stable: StableAppClient | null = null
  let stopFollowing: (() => void) | null = null
  let reins: Reins | null = null
  try {
    const { db } = database
    // Stable's tools at the Stable service; every other app's from its registry (D37)
    const toolbox = new AppToolbox([{ kind: 'remote', app: 'stable', url: config.stableUrl, token: config.appToken }])
    reins = new Reins({
      db,
      events: new ReinsEventBus(),
      actor: await owner(db),
      toolbox,
      factory: factoryOverHttp(config.factoryUrl, config.appToken),
      warmSeconds: config.warmSeconds
    })
    await reins.init()
    stable = new StableAppClient(config.stableUrl, { app: REINS_APP, toolContract: AGENT_CONTRACT, token: config.appToken, peer: reins.turns.peer })
    reins.turns.link(stable)
    stopFollowing = toolbox.follow(stable, config.appToken)
    stable.start()
    reins.start()

    const activeReins = reins
    const activeStable = stable
    const root = new Hono()
    root.onError((error, context) => {
      console.error('Reins error', error)
      return context.json({ error: { code: 'internal' } }, 500)
    })
    root.get('/api/health', c => c.json({ ok: true, stable: activeStable.connected }))
    root.route('/', reinsRoutes(() => activeReins, { appToken: config.appToken }))
    const listener = await listenHttp(serve, root, config.host, config.port)
    return {
      reins: activeReins,
      url: listener.url,
      stop: async () => {
        activeReins.stop()
        stopFollowing?.()
        activeStable.close()
        await listener.close()
        await database.close()
      }
    }
  } catch (error) {
    reins?.stop()
    stopFollowing?.()
    stable?.close()
    await database.close().catch(() => {})
    throw error
  }
}
