import { AppToolbox } from '@corral/app-tools'
import type { Actor } from '@corral/core'
import { openDatabase, schema, type Database } from '@corral/db'
import { factoryOverHttp, Reins, REINS_APP, ReinsEventBus, reinsRoutes } from '@corral/reins'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { StableAppClient } from '@corral/stable/client'
import { serve, type ServerType } from '@hono/node-server'
import { asc } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import type { ReinsConfig } from './config.ts'

export interface RunningReins {
  reins: Reins
  url: string
  stop(): Promise<void>
}

// Who web requests act as: Corral's one human (D1), whom Factory created on
// its first start. Reins makes them if it starts first.
async function owner(db: Database): Promise<Actor> {
  const [existing] = await db.select().from(schema.users).orderBy(asc(schema.users.createdAt)).limit(1)
  const user = existing ?? (await db.insert(schema.users).values({ name: 'Owner' }).returning())[0]!
  return { kind: 'human', userId: user.id }
}

// Reins on its own (D36, docs/reins.md): its API for the web app and other
// apps, attached to Stable as app `reins`, with Factory reached over HTTP.
export async function startReins(config: ReinsConfig): Promise<RunningReins> {
  const database = await openDatabase({ driver: 'postgres', url: config.databaseUrl })
  const { db } = database
  const toolbox = new AppToolbox([
    { kind: 'remote', app: 'factory', url: config.factoryUrl, token: config.appToken },
    { kind: 'remote', app: 'stable', url: config.stableUrl, token: config.appToken },
    ...config.appTools.map(({ app, url }) => ({ kind: 'remote' as const, app, url, token: config.appToken }))
  ])
  const reins = new Reins({
    db,
    events: new ReinsEventBus(),
    actor: await owner(db),
    toolbox,
    factory: factoryOverHttp(config.factoryUrl, config.appToken),
    warmSeconds: config.warmSeconds
  })
  await reins.init()
  const stable = new StableAppClient(config.stableUrl, { app: REINS_APP, toolContract: AGENT_CONTRACT, token: config.appToken, peer: reins.turns.peer })
  reins.turns.link(stable)
  stable.start()
  reins.start()

  const root = new Hono()
  root.get('/api/health', c => c.json({ ok: true }))
  root.route('/', reinsRoutes(() => reins, { appToken: config.appToken }))
  let server!: ServerType
  const url = await new Promise<string>((resolve, reject) => {
    server = serve({ fetch: root.fetch, hostname: config.host, port: config.port }, (info: AddressInfo) => {
      resolve(`http://${info.address.includes(':') ? `[${info.address}]` : info.address}:${info.port}`)
    })
    server.once('error', reject)
  })
  return {
    reins,
    url,
    stop: async () => {
      reins.stop()
      stable.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        if ('closeAllConnections' in server) (server as { closeAllConnections(): void }).closeAllConnections()
      })
      await database.close()
    }
  }
}
