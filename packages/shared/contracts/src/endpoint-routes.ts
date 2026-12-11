import { endpoints, type EndpointKey, type EndpointParams, type EndpointResponse, type Endpoints, type EndpointSpec } from './endpoints.ts'
import type { ApiErrorBody } from './errors.ts'
import { zValidator } from '@hono/zod-validator'
import type { Context, Hono, MiddlewareHandler, ValidationTargets } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { z, ZodType } from 'zod'

// What a handler gets, already checked against the endpoint's schemas
interface EndpointRequest<K extends EndpointKey> {
  params: EndpointParams<K>
  body: Endpoints[K] extends { body: infer Schema extends ZodType } ? z.output<Schema> : undefined
  query: Endpoints[K] extends { query: infer Schema extends ZodType } ? z.output<Schema> : undefined
}

// The endpoint's JSON, sent with its status; or a whole response (a file, a stream)
type Answer<K extends EndpointKey> = EndpointResponse<K> | Response
type EndpointHandler<K extends EndpointKey> = (request: EndpointRequest<K>, c: Context) => Answer<K> | Promise<Answer<K>>
type EndpointRoute<K extends EndpointKey> = EndpointHandler<K> | { use: MiddlewareHandler[], handle: EndpointHandler<K> }

// One route per endpoint of the server's: a missing or unknown one doesn't typecheck
export type EndpointRoutes<Keys extends EndpointKey> = { [K in Keys]: EndpointRoute<K> }

// Validation failures get the same error shape as every other API error
function validate<Target extends keyof ValidationTargets>(target: Target, schema: ZodType): MiddlewareHandler {
  return zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: result.error.issues } }, 400)
    }
  })
}

// A JSON body that may be left out, which then reads as {}
function optionalJson(schema: ZodType): MiddlewareHandler {
  return async (c, next) => {
    const raw = await c.req.text()
    let data: unknown = {}
    if (raw.trim() !== '') {
      try {
        data = JSON.parse(raw)
      } catch {
        return c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: [{ path: [], message: 'Invalid JSON body' }] } }, 400)
      }
    }
    const parsed = schema.safeParse(data)
    if (!parsed.success) return c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: parsed.error.issues } }, 400)
    c.set('body' as never, parsed.data as never)
    await next()
  }
}

const valid = (c: Context, target: 'json' | 'query') => (c.req.valid as (target: string) => unknown)(target)

// Registers a server's endpoints, `keys` (FACTORY_ENDPOINTS or
// REINS_ENDPOINTS), in their order in endpoints.ts. Node only: web never
// imports this.
export function registerEndpoints<Keys extends EndpointKey>(app: Hono, keys: readonly Keys[], routes: EndpointRoutes<Keys>): void {
  for (const key of keys) {
    const spec: EndpointSpec = endpoints[key]
    const route = routes[key] as unknown as EndpointRoute<EndpointKey>
    const { use, handle } = typeof route === 'function' ? { use: [], handle: route } : route
    const [method, path] = key.split(' ') as [string, string]
    const json = spec.body && !('raw' in spec.body) ? spec.body : null
    const chain: MiddlewareHandler[] = [...use]
    if (json) chain.push(spec.optionalBody ? optionalJson(json) : validate('json', json))
    if (spec.query) chain.push(validate('query', spec.query))
    chain.push(async (c) => {
      const body = !json ? undefined : spec.optionalBody ? c.get('body' as never) : valid(c, 'json')
      const query = spec.query ? valid(c, 'query') : undefined
      const answer = await handle({ params: c.req.param(), body, query } as EndpointRequest<EndpointKey>, c)
      if (answer instanceof Response) return answer
      if (spec.status === 204) return c.body(null, 204)
      return c.json(answer as never, (spec.status ?? 200) as ContentfulStatusCode)
    })
    app.on(method, path, ...chain as [MiddlewareHandler])
  }
}
