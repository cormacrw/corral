import { bearerTokenMatches } from '@corral/app-tools'
import { ApiFailure, fromDatabaseError, REINS_ENDPOINTS, SSE_HEARTBEAT_MS, type ApiErrorBody, type ServerEvent } from '@corral/contracts'
import { actorSchema } from '@corral/contracts/app-links'
import { registerEndpoints } from '@corral/contracts/endpoint-routes'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { patchAgent, toReinsAgent, ensureAgent } from './agent.ts'
import { attention } from './attention.ts'
import { ToolError } from './conversations.ts'
import { isReinsEvent } from './events.ts'
import type { Reins } from './reins.ts'
import { findConversation } from './state.ts'

const startForInput = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string().min(1),
  text: z.string().min(1),
  taskRef: z.string().optional(),
  createdBy: actorSchema,
  shown: z.boolean().optional()
})

const triageInput = z.object({ ids: z.array(z.uuid()).max(1000) })

function onError(error: Error, c: Parameters<Parameters<Hono['onError']>[0]>[1]) {
  const failure = error instanceof ApiFailure ? error : fromDatabaseError(error)
  if (failure) return c.json<ApiErrorBody>({ error: failure.body }, failure.status)
  if (error instanceof z.ZodError) return c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: error.issues } }, 400)
  if (error instanceof SyntaxError) return c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: [{ path: [], message: 'Invalid JSON body' }] } }, 400)
  if (error instanceof ToolError) return c.json<ApiErrorBody>({ error: { code: 'conflict', constraint: error.message } }, 409)
  console.error(error)
  return c.json({ error: { code: 'internal' } }, 500)
}

// Reins' API (D36): /api/reins/** for the web app, keeping /api/plan/**'s
// shapes, and /api/reins/app/** for other apps with the app token. Reins is
// read only inside handlers: route enumeration (the PM coverage check)
// touches no services.
export function reinsRoutes(reins: () => Reins, options: { appToken?: string | undefined } = {}): Hono {
  const app = new Hono().basePath('/api').onError(onError)
  const r = reins
  registerEndpoints(app, REINS_ENDPOINTS, {
    'GET /reins/sessions': () => r().conversations.list(),
    'POST /reins/sessions': ({ body }) => r().conversations.start(body.projectId, body, r().actor),
    // With each ended turn's step count, for the web's "N steps"
    'GET /reins/sessions/:id': async ({ params }) => ({ ...await r().conversations.get(params.id), turnSteps: await r().turns.stepCounts(params.id) }),
    'PATCH /reins/sessions/:id': ({ params, body }) => r().conversations.setRuntime(params.id, body.runtime),
    'POST /reins/sessions/:id/messages': ({ params, body }) => r().conversations.message(params.id, { text: body.text, taskRef: body.taskRef }, r().actor),
    'POST /reins/sessions/:id/actions/:actionId': ({ params, body }) => r().actions.resolve(params.id, params.actionId, body.decision, r().actor),
    'POST /reins/sessions/:id/close': ({ params }) => r().conversations.close(params.id, r().actor),
    'POST /reins/sessions/:id/read': ({ params }) => r().conversations.markRead(params.id),
    'GET /reins/turns/:id/transcript': ({ params }) => r().turns.transcript(params.id),
    'POST /reins/turns/:id/stop': async ({ params }) => {
      const turn = await r().turns.find(params.id)
      if (!turn) throw new ApiFailure(404, { code: 'not_found' })
      if (!await r().turns.stop(turn.id, 'Stopped by the human', { human: true })) throw new ApiFailure(409, { code: 'conflict', constraint: 'run_not_active' })
      return r().conversations.toSession(await findConversation(r().db, turn.conversationId), null)
    },
    'GET /reins/attention': () => attention(r().db),
    'GET /reins/agent': async () => toReinsAgent(r().db, await ensureAgent(r().db)),
    'PATCH /reins/agent': async ({ body }) => {
      const agent = await toReinsAgent(r().db, await patchAgent(r().db, body))
      // A resumed agent's waiting turns start now
      if (body.paused === false) void r().turns.dispatch().catch(error => console.error('Starting turns failed', error))
      return agent
    },
    'POST /reins/plans/:id/approve': ({ params, body }) => r().factory.approvePlan(params.id, r().actor, body.to),
    'POST /reins/plans/:id/discard': ({ params }) => r().factory.discardPlan(params.id, r().actor),
    'GET /reins/events': (_, c) => streamSSE(c, async (stream) => {
      const aborted = new Promise<void>(resolve => stream.onAbort(resolve))
      const send = (event: ServerEvent) => {
        if (!stream.aborted) void stream.writeSSE({ event: event.type, data: JSON.stringify(event) }).catch(() => {})
      }
      const unsubscribe = r().events.subscribe((event) => {
        if (isReinsEvent(event)) send(event)
      })
      // Cloudflare drops proxied connections idle for ~100 s (D12)
      const heartbeat = setInterval(() => {
        if (!stream.aborted) void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {})
      }, SSE_HEARTBEAT_MS)
      try {
        await stream.writeSSE({ event: 'ready', data: '' })
        if (!stream.aborted) await aborted
      } catch {
        // Client disconnected during handshake
      } finally {
        clearInterval(heartbeat)
        unsubscribe()
      }
    })
  })

  // Other apps: Factory starts recovery triage and design builds here, and
  // says when approving a plan closed its conversation
  const apps = new Hono()
  apps.use('*', async (c, next) => {
    if (!options.appToken || !bearerTokenMatches(c.req.header('authorization'), options.appToken)) return c.json({ error: 'unauthorized' }, 401)
    await next()
  })
  apps.post('/ready', async (c) => {
    await r().conversations.assertTurnPossible()
    return c.json({ ok: true })
  })
  apps.post('/conversations', async (c) => {
    const input = startForInput.parse(await c.req.json())
    return c.json(await r().conversations.startFor(input))
  })
  apps.post('/conversations/:id/plan-approved', async (c) => {
    await r().conversations.planApproved(c.req.param('id'))
    return c.json({ ok: true })
  })
  apps.post('/conversations/:id/plan-changed', async (c) => {
    await r().conversations.planChanged(c.req.param('id'))
    return c.json({ ok: true })
  })
  apps.post('/triage', async (c) => {
    const { ids } = triageInput.parse(await c.req.json())
    return c.json({ conversations: await r().conversations.triage(ids) })
  })
  app.route('/reins/app', apps)
  return app
}
