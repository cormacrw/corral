import { DESIGN_API_PATH } from '@corral/contracts'
import { BUNDLE_HEADERS, bundleContentType } from '@corral/core'
import { Hono } from 'hono'
import { DesignError, type Design } from './design.ts'

// The Design module's API (D41), mounted on the Factory server when Design
// is embedded, or on apps/design-svc. Design is read through a getter, so
// routes can be registered before it exists.
export function designRoutes(design: () => Design): Hono {
  const api = new Hono()
  api.onError((error, c) => {
    if (error instanceof DesignError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    if (error instanceof URIError) return c.json({ error: { code: 'not_found' } }, 404)
    throw error
  })
  api.get('/projects', async c => c.json(await design().projects()))
  api.get('/projects/:project/catalog', async c => c.json(await design().catalog(c.req.param('project'))))
  api.post('/projects/:project/builds', async c => c.json(await design().rebuild(c.req.param('project')), 201))
  api.get('/projects/:project/components/:component', async c => c.json(await design().component(c.req.param('project'), c.req.param('component'))))
  // The catalog bundle's files. They are untrusted (D41): always with the
  // sandbox CSP, so even opened directly they get an opaque origin and no
  // network, and never as JSON or inline in a page of Corral's.
  api.get('/projects/:project/catalog/*', async (c) => {
    const raw = c.req.path.slice(c.req.path.indexOf('/catalog/') + '/catalog/'.length)
    const file = await design().file(c.req.param('project'), decodeURIComponent(raw))
    if (!file) return c.body('Not found', 404, { ...BUNDLE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    // The address stays while the catalog behind it changes: the browser
    // asks each time, and gets the file again only from a newer build
    const headers = { ...BUNDLE_HEADERS, 'content-type': bundleContentType(file.path), 'cache-control': 'private, no-cache', 'etag': `"${file.build}"` }
    const known = c.req.header('if-none-match')?.split(',').map(tag => tag.trim().replace(/^W\//, ''))
    if (known?.includes(headers.etag)) return c.body(null, 304, headers)
    return c.body(file.data as Uint8Array<ArrayBuffer>, 200, headers)
  })
  return new Hono().route(DESIGN_API_PATH, api)
}
