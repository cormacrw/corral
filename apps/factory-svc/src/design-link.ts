import { bearerTokenMatches } from '@corral/app-tools'
import type { DesignerLoad, FactoryDesignersLink } from '@corral/contracts/app-links'
import { ACTIVE_RUN_STATES, isAgentPaused } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, asc, count, eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { DesignVersion } from '@corral/contracts'
import { recordSessionHead } from './designs.ts'
import type { EventBus } from './events.ts'
import { loadTasks } from './task-views.ts'

// What Design says it sent: enough for a session's head (D41)
const sentVersion = z.object({
  sessionId: z.string().uuid(),
  sessionTitle: z.string().optional(),
  number: z.number().int().positive(),
  covers: z.array(z.object({ componentId: z.string(), title: z.string(), stories: z.array(z.object({ id: z.string(), title: z.string() })) }))
}).loose()

const { agents, runs } = schema

// What Design asks of Factory (D40, D41): each designer agent with its
// controls and its active Factory design runs, so a session turn counts
// against the same concurrency as design tasks. Design reads no Factory
// table itself.
export function factoryDesigners(db: Database, now: () => Date = () => new Date(), events?: EventBus): FactoryDesignersLink {
  return {
    async versionSent(version) {
      await recordSessionHead(db, version.sessionId, [version])
      // Live refresh: the pinned tasks' pins may be stale now
      const pinned = await db.select({ taskId: schema.taskDesignPins.taskId }).from(schema.taskDesignPins).where(eq(schema.taskDesignPins.sessionId, version.sessionId))
      if (events) for (const task of await loadTasks(db, pinned.map(p => p.taskId))) events.publish({ type: 'task.updated', task })
    },
    async designers(): Promise<DesignerLoad[]> {
      const rows = await db.select().from(agents).where(eq(agents.role, 'designer')).orderBy(asc(agents.createdAt), asc(agents.id))
      if (!rows.length) return []
      const active = await db.select({ agentId: runs.agentId, n: count() }).from(runs)
        .where(and(inArray(runs.agentId, rows.map(row => row.id)), inArray(runs.state, [...ACTIVE_RUN_STATES]))).groupBy(runs.agentId)
      const byAgent = new Map(active.map(row => [row.agentId, row.n]))
      return rows.map(row => ({
        id: row.id, name: row.name, runtime: row.runtime, model: row.model, concurrency: row.concurrency,
        paused: isAgentPaused(row, now()), factoryRuns: byAgent.get(row.id) ?? 0
      }))
    }
  }
}

// The same over HTTP for standalone Design, behind the shared app token
export function designLinkRoutes(link: FactoryDesignersLink, token: string | undefined): Hono {
  const routes = new Hono()
  routes.use('*', async (c, next) => {
    if (!token || !bearerTokenMatches(c.req.header('authorization'), token)) return c.json({ error: 'unauthorized' }, 401)
    await next()
  })
  routes.get('/designers', async c => c.json(await link.designers()))
  routes.post('/versions', async (c) => {
    const parsed = sentVersion.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: { code: 'invalid_input', issues: parsed.error.issues } }, 400)
    const version = parsed.data
    await link.versionSent?.(version as unknown as DesignVersion)
    return c.body(null, 204)
  })
  return routes
}
