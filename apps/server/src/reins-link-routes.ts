import { ApiFailure, fromDatabaseError, type ApiErrorBody } from '@corral/contracts'
import { AGENT_ROLES, type Actor } from '@corral/core'
import type { FactoryLink } from '@corral/contracts/app-links'
import { Hono } from 'hono'
import { z } from 'zod'

const actor = z.union([
  z.object({ kind: z.literal('human'), userId: z.string() }).loose(),
  z.object({ kind: z.literal('agent'), role: z.enum(AGENT_ROLES), runId: z.string() }).loose(),
  z.object({ kind: z.literal('system'), component: z.enum(['scheduler', 'server']) })
])

// FactoryLink over HTTP (D36): what standalone Reins asks of Factory about
// its conversations, for the app token every Corral app shares. Without a
// token every request is refused. The link is read only inside handlers.
export function reinsLinkRoutes(link: () => FactoryLink, token: string | undefined): Hono {
  const routes = new Hono()
  routes.onError((error, c) => {
    const failure = error instanceof ApiFailure ? error : fromDatabaseError(error)
    if (failure) return c.json<ApiErrorBody>({ error: failure.body }, failure.status)
    if (error instanceof z.ZodError) return c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: error.issues } }, 400)
    console.error(error)
    return c.json({ error: { code: 'internal' } }, 500)
  })
  routes.use('*', async (c, next) => {
    if (!token || c.req.header('authorization') !== `Bearer ${token}`) return c.json({ error: 'unauthorized' }, 401)
    await next()
  })
  const body = async <T extends z.ZodType>(c: { req: { json(): Promise<unknown> } }, schema: T): Promise<z.output<T>> => schema.parse(await c.req.json())
  routes.get('/conversations/:id/plans', async c => c.json(await link().plans(c.req.param('id'))))
  routes.post('/conversations/:id/closable', async c => c.json(await link().closable(c.req.param('id'), (await body(c, z.object({ actor }))).actor as Actor)))
  routes.post('/conversations/:id/closing', async c => c.json(await link().closing(c.req.param('id'), (await body(c, z.object({ actor }))).actor as Actor)))
  routes.post('/conversations/:id/question', async (c) => {
    const input = await body(c, z.object({ questionId: z.string(), retryOptions: z.array(z.string()) }))
    await link().questionAsked(c.req.param('id'), input.questionId, input.retryOptions)
    return c.json({ ok: true })
  })
  routes.post('/conversations/:id/answer', async (c) => {
    const input = await body(c, z.object({ questionId: z.string().nullable(), text: z.string(), actor }))
    await link().answered(c.req.param('id'), input.questionId, input.text, input.actor as Actor)
    return c.json({ ok: true })
  })
  routes.post('/plans/:id/approve', async (c) => {
    const input = await body(c, z.object({ actor, to: z.enum(['ready', 'backlog']).default('ready') }))
    return c.json(await link().approvePlan(c.req.param('id'), input.actor as Actor, input.to))
  })
  routes.post('/plans/:id/discard', async c => c.json(await link().discardPlan(c.req.param('id'), (await body(c, z.object({ actor }))).actor as Actor)))
  return routes
}
