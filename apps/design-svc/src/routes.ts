import { DESIGN_API_PATH, designMessageInput, designVersionInput, startDesignSessionInput } from '@corral/contracts'
import { BUNDLE_HEADERS, bundleContentType } from '@corral/core'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { DesignLink } from '@corral/contracts/app-links'
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { DesignError, type Design } from './design.ts'
import { SessionError } from './sessions.ts'

const SSE_HEARTBEAT_MS = 25_000

type BundleFile = { data: Uint8Array, path: string, build: string } | null

// Untrusted bundle files (D41): always with the sandbox CSP, so even opened
// directly they get an opaque origin and no network, and never as JSON or
// inline in a page of Corral's. The address stays while the bundle behind it
// changes: the browser asks each time, and gets the file again only from a
// newer build.
function serveBundle(c: Context, file: BundleFile) {
  if (!file) return c.body('Not found', 404, { ...BUNDLE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  const headers = { ...BUNDLE_HEADERS, 'content-type': bundleContentType(file.path), 'cache-control': 'private, no-cache', 'etag': `"${file.build}"` }
  const known = c.req.header('if-none-match')?.split(',').map(tag => tag.trim().replace(/^W\//, ''))
  if (known?.includes(headers.etag)) return c.body(null, 304, headers)
  return c.body(file.data as Uint8Array<ArrayBuffer>, 200, headers)
}

const rest = (c: Context, marker: string) => decodeURIComponent(c.req.path.slice(c.req.path.indexOf(marker) + marker.length))

function bearerTokenMatches(header: string | undefined, token: string): boolean {
  const bearer = header?.match(/^Bearer (.+)$/)?.[1]
  if (!bearer) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(bearer), digest(token))
}

// What Factory asks Design (D41) over HTTP, behind the shared app token:
// DesignLink, for standalone Design
export function designLinkRoutes(link: () => DesignLink, token: string | undefined): Hono {
  const routes = new Hono()
  routes.onError((error, c) => {
    if (error instanceof SessionError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: { code: 'invalid_input', issues: [] } }, 400)
    throw error
  })
  routes.use('*', async (c, next) => {
    if (!token || !bearerTokenMatches(c.req.header('authorization'), token)) return c.json({ error: { code: 'unauthorized' } }, 401)
    await next()
  })
  const tasksInput = z.object({ tasks: z.array(z.object({ ref: z.string(), title: z.string(), status: z.string() })) })
  routes.get('/sessions/:id/versions', async c => c.json(await link().listVersions(c.req.param('id'))))
  routes.get('/sessions/:id/versions/:number', async (c) => {
    const number = c.req.param('number')
    return c.json(await link().getVersion(c.req.param('id'), number === 'latest' ? undefined : Number(number)))
  })
  routes.post('/sessions/:id/versions', async c => c.json(await link().sendVersion(c.req.param('id'), designVersionInput.parse(await c.req.json()).note ?? ''), 201))
  routes.put('/versions/:id/tasks', async (c) => {
    await link().buildTasks(c.req.param('id'), tasksInput.parse(await c.req.json()).tasks)
    return c.body(null, 204)
  })
  return routes
}

// The Design module's API (D41), mounted on the Factory server when Design
// is embedded, or on apps/design-svc. Design is read through a getter, so
// routes can be registered before it exists.
export function designRoutes(design: () => Design): Hono {
  const api = new Hono()
  api.onError((error, c) => {
    if (error instanceof DesignError || error instanceof SessionError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    if (error instanceof z.ZodError) return c.json({ error: { code: 'invalid_input', issues: error.issues } }, 400)
    if (error instanceof SyntaxError) return c.json({ error: { code: 'invalid_input', issues: [{ message: 'Invalid JSON body' }] } }, 400)
    if (error instanceof URIError) return c.json({ error: { code: 'not_found' } }, 404)
    throw error
  })
  api.get('/projects', async c => c.json(await design().projects()))
  api.get('/projects/:project/catalog', async c => c.json(await design().catalog(c.req.param('project'))))
  api.post('/projects/:project/builds', async c => c.json(await design().rebuild(c.req.param('project')), 201))
  api.get('/projects/:project/components/:component', async c => c.json(await design().component(c.req.param('project'), c.req.param('component'))))
  api.get('/projects/:project/catalog/*', async c => serveBundle(c, await design().file(c.req.param('project'), rest(c, '/catalog/'))))

  api.get('/sessions', async c => c.json(await design().sessions.list({ project: c.req.query('project'), componentId: c.req.query('component') })))
  api.post('/sessions', async c => c.json(await design().startSession(startDesignSessionInput.parse(await c.req.json())), 201))
  api.get('/sessions/:id', async c => c.json(await design().sessions.detail(c.req.param('id'))))
  api.post('/sessions/:id/messages', async c => c.json(await design().sendMessage(c.req.param('id'), designMessageInput.parse(await c.req.json()).text), 201))
  // Send to Factory: the human freezes the preview as the next version (D41)
  api.post('/sessions/:id/versions', async c => c.json(await design().sendVersion(c.req.param('id'), designVersionInput.parse(await c.req.json().catch(() => ({}))).note ?? ''), 201))
  api.post('/sessions/:id/stop', async c => c.json(await design().stopSession(c.req.param('id'))))
  // The session's preview: whatever its last good bundle is now
  api.get('/sessions/:id/preview/*', async c => serveBundle(c, await design().previewFile(c.req.param('id'), rest(c, '/preview/'))))
  // Live: sessions changing and running turns' transcripts, as Reins streams Chat turns
  api.get('/events', c => streamSSE(c, async (stream) => {
    const aborted = new Promise<void>(resolve => stream.onAbort(resolve))
    const unsubscribe = design().sessions.subscribe((event) => {
      if (!stream.aborted) void stream.writeSSE({ event: event.type, data: JSON.stringify(event) }).catch(() => {})
    })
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
  }))
  return new Hono().route(DESIGN_API_PATH, api)
}
