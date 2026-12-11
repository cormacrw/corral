import { addLibrarySourceInput, LIBRARY_DASHBOARD_WINDOWS } from '@corral/contracts'
import { isUuid } from '@corral/core'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { Library } from './library.ts'
import { LibraryError } from './pages.ts'

export const LIBRARY_API = '/api/library'

const itemsQuery = z.object({ status: z.enum(['pending', 'absorbed', 'discarded']).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) })
const dashboardQuery = z.object({ days: z.coerce.number().pipe(z.union(LIBRARY_DASHBOARD_WINDOWS.map(days => z.literal(days)))).default(30) })

function invalid(c: Context, message: string) {
  return c.json({ error: { code: 'invalid_input', issues: [{ message }] } }, 400)
}

// The Library module's API (docs/library.md §The Library module), mounted on
// the Factory server when Library is embedded, or on apps/library-svc. The
// library is read through a getter, so routes can be registered before it exists.
export function libraryRoutes(library: () => Library): Hono {
  const api = new Hono()
  api.onError((error, c) => {
    if (error instanceof LibraryError) return invalid(c, error.message)
    if (error instanceof z.ZodError) return invalid(c, z.prettifyError(error))
    if (error instanceof URIError || error instanceof SyntaxError) return invalid(c, error.message)
    throw error
  })
  api.get('/status', async c => c.json(await library().status()))
  api.get('/projects', async c => c.json(await library().pages.projects()))
  // Every page; ?project=<key> for one project's, ?project= (empty) for the top level's
  api.get('/pages', async (c) => {
    const project = c.req.query('project')
    return c.json(await library().pages.list(project === undefined ? undefined : project || null))
  })
  // A page by its path, in a project when ?project=<key> is given, else at the top level
  api.get('/pages/*', async (c) => {
    const raw = c.req.path.slice(`${LIBRARY_API}/pages/`.length)
    const path = decodeURIComponent(raw)
    const page = await library().pages.get(c.req.query('project') || null, path)
    return page ? c.json(page) : c.json({ error: { code: 'not_found' } }, 404)
  })
  api.get('/search', async (c) => {
    const query = c.req.query('q')?.trim()
    return c.json(query ? await library().pages.search(query, 20, c.req.query('project') || undefined) : [])
  })
  api.post('/sources', async (c) => {
    const body = addLibrarySourceInput.parse(await c.req.json().catch(() => ({})))
    return c.json(await library().addSource(body.repository), 201)
  })
  api.delete('/sources/:id', async (c) => {
    const id = c.req.param('id')
    if (!isUuid(id)) return c.json({ error: { code: 'not_found' } }, 404)
    await library().sources.remove(id)
    return c.body(null, 204)
  })
  api.post('/sync', (c) => {
    void library().sync()
    return c.json({ syncing: true }, 202)
  })
  api.get('/items', async (c) => {
    const query = itemsQuery.parse(c.req.query())
    return c.json(await library().sources.items(query.status, query.limit))
  })
  api.get('/turns/:id/transcript', async (c) => {
    const id = c.req.param('id')
    if (!isUuid(id)) return c.json({ error: { code: 'not_found' } }, 404)
    const events = await library().librarian.transcript(id)
    return events ? c.json(events) : c.json({ error: { code: 'not_found' } }, 404)
  })
  api.post('/turns/stop', c => c.json({ stopped: library().librarian.stop('Stopped from the Library module') }))
  api.get('/dashboard', async c => c.json(await library().dashboard(dashboardQuery.parse(c.req.query()).days)))
  return new Hono().route(LIBRARY_API, api)
}
