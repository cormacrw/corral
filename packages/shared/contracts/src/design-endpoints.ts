import { z } from 'zod'
import type { DesignCatalog, DesignComponent, DesignProject, DesignSession, DesignSessionSummary, DesignVersion } from './design.ts'
import { reply, type PathParams, type Reply } from './endpoints.ts'

export const startDesignSessionInput = z.object({
  project: z.string().min(1),
  componentId: z.string().min(1).nullable(),
  message: z.string().trim().min(1)
})
export const designMessageInput = z.object({ text: z.string().trim().min(1) })
export const designVersionInput = z.object({ note: z.string().max(4000).optional() })

// Served separately from Factory, under /api/design. The two wildcard
// routes serve sandboxed files directly, outside the JSON client.
export const DESIGN_API_PATH = '/api/design'
export const designEndpoints = {
  'GET /projects': { response: reply<DesignProject[]>() },
  'GET /projects/:project/catalog': { response: reply<DesignCatalog>() },
  'POST /projects/:project/builds': { response: reply<DesignProject>() },
  'GET /projects/:project/components/:component': { response: reply<DesignComponent>() },
  'GET /projects/:project/catalog/*': {},
  'GET /sessions': { response: reply<DesignSessionSummary[]>() },
  'POST /sessions': { body: startDesignSessionInput, response: reply<DesignSession>() },
  'GET /sessions/:id': { response: reply<DesignSession>() },
  'POST /sessions/:id/messages': { body: designMessageInput, response: reply<DesignSession>() },
  'POST /sessions/:id/stop': { response: reply<DesignSession>() },
  'POST /sessions/:id/versions': { body: designVersionInput, response: reply<DesignVersion>() },
  'GET /sessions/:id/preview/*': {},
  // Server-sent events: design.session and design.turn.events
  'GET /events': {}
} as const

export type DesignEndpoints = typeof designEndpoints
export type DesignEndpoint = keyof DesignEndpoints
type Params<K extends DesignEndpoint> = PathParams<K> | (K extends `${string}/*` ? '*' : never)
export type DesignRequest<K extends DesignEndpoint> =
  DesignEndpoints[K] extends { body: infer Body extends z.ZodType }
    ? { body: z.input<Body> } & (Params<K> extends never ? unknown : { params: Record<Params<K>, string> })
    : Params<K> extends never ? undefined : { params: Record<Params<K>, string> }
export type DesignResponse<K extends DesignEndpoint> = DesignEndpoints[K] extends { response: Reply<infer T> } ? T : Blob
