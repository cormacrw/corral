import { Hono } from 'hono'
import { z } from 'zod'

// The agent tools each app in Corral offers the Plan agent (D35). An app
// publishes a catalogue: each tool's name, description, input as JSON Schema,
// and whether a human must confirm it. The agent is offered every app's tools;
// a call goes back to the app that owns the tool. Apps never see each other's
// code, only these specs.

export type ToolConfirm = 'never' | 'always'

export interface AppToolSpec {
  app: string
  // Unique across Corral: an app other than Factory prefixes its own, e.g. stable_list_machines
  name: string
  description: string
  inputSchema: Record<string, unknown>
  confirm: ToolConfirm
}

// Who's asking, and in which conversation
export interface AppToolContext {
  conversationId: string
  projectId: string | null
  actor: unknown
}

export type AppToolOutcome =
  | { ok: true, result: unknown }
  | { ok: false, error: string }
  // A confirm-required tool called without confirmation: what the card says
  | { ok: 'confirm', summary: string }

export interface AppTool<Input extends z.ZodObject = z.ZodObject> {
  name: string
  description: string
  input: Input
  confirm: ToolConfirm
  // What a confirm card says the call will do
  summary?(input: z.output<Input>, context: AppToolContext): string | Promise<string>
  run(input: z.output<Input>, context: AppToolContext): Promise<unknown>
}

export function defineTool<Input extends z.ZodObject>(tool: AppTool<Input>): AppTool {
  return tool as unknown as AppTool
}

export const APP_TOOL_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/

export function toolSpec(app: string, tool: AppTool): AppToolSpec {
  const inputSchema = z.toJSONSchema(tool.input) as Record<string, unknown>
  delete inputSchema.$schema
  return { app, name: tool.name, description: tool.description, inputSchema, confirm: tool.confirm }
}

const callSchema = z.object({
  tool: z.string(),
  input: z.unknown(),
  context: z.object({ conversationId: z.string(), projectId: z.string().nullable(), actor: z.unknown() }),
  confirmed: z.boolean().default(false)
})
export type AppToolCall = z.input<typeof callSchema>

// Runs one call against an app's own tools: validates the input, asks for a
// card when the tool needs confirming, and turns failures into words
export async function callTool(tools: readonly AppTool[], call: AppToolCall): Promise<AppToolOutcome> {
  const parsed = callSchema.parse(call)
  const tool = tools.find(t => t.name === parsed.tool)
  if (!tool) return { ok: false, error: `No tool named ${parsed.tool}` }
  const input = tool.input.safeParse(parsed.input ?? {})
  if (!input.success) return { ok: false, error: `${tool.name} was not called: ${z.prettifyError(input.error)}` }
  const context = parsed.context as AppToolContext
  try {
    if (tool.confirm === 'always' && !parsed.confirmed) {
      return { ok: 'confirm', summary: await tool.summary?.(input.data, context) ?? `Run ${tool.name}` }
    }
    return { ok: true, result: await tool.run(input.data, context) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// An app's catalogue over HTTP, at <app>/api/agent-tools (GET lists, POST
// /call calls), for the app token every Corral app shares
export function appToolRoutes(app: string, tools: readonly AppTool[], token: string | undefined): Hono {
  const routes = new Hono()
  routes.use('*', async (context, next) => {
    if (!token || context.req.header('authorization') !== `Bearer ${token}`) return context.json({ error: 'unauthorized' }, 401)
    await next()
  })
  routes.get('/', context => context.json({ app, tools: tools.map(tool => toolSpec(app, tool)) }))
  routes.post('/call', async context => context.json(await callTool(tools, await context.req.json() as AppToolCall)))
  return routes
}

// Where an app's tools are: in this process, or another app's server
export type ToolSource =
  | { kind: 'local', app: string, tools: readonly AppTool[] }
  | { kind: 'remote', app: string, url: string, token: string }

const CATALOGUE_TTL_MS = 60_000
const REMOTE_TIMEOUT_MS = 120_000

// Every app's tools, for the Plan agent. A catalogue is cached for a minute;
// an app that can't be reached is left out rather than failing the turn.
export class AppToolbox {
  #sources: ToolSource[]
  #cache: { at: number, specs: AppToolSpec[] } | null = null

  constructor(sources: ToolSource[] = []) {
    this.#sources = sources
  }

  add(source: ToolSource): void {
    this.#sources.push(source)
    this.#cache = null
  }

  async specs(): Promise<AppToolSpec[]> {
    if (this.#cache && Date.now() - this.#cache.at < CATALOGUE_TTL_MS) return this.#cache.specs
    const lists = await Promise.all(this.#sources.map(source => this.#catalogue(source).catch((error: unknown) => {
      console.warn(`${source.app}'s agent tools are unavailable: ${error instanceof Error ? error.message : String(error)}`)
      return []
    })))
    const specs = lists.flat()
    this.#cache = { at: Date.now(), specs }
    return specs
  }

  async spec(name: string): Promise<AppToolSpec | null> {
    return (await this.specs()).find(spec => spec.name === name) ?? null
  }

  async call(name: string, input: unknown, context: AppToolContext, confirmed = false): Promise<AppToolOutcome> {
    const spec = await this.spec(name)
    const source = spec && this.#sources.find(s => s.app === spec.app)
    if (!spec || !source) return { ok: false, error: `No tool named ${name}` }
    const call: AppToolCall = { tool: name, input, context, confirmed }
    if (source.kind === 'local') return callTool(source.tools, call)
    const response = await fetch(new URL('/api/agent-tools/call', source.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${source.token}` },
      body: JSON.stringify(call),
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
    })
    if (!response.ok) return { ok: false, error: `${spec.app} refused the call (${response.status})` }
    return await response.json() as AppToolOutcome
  }

  async #catalogue(source: ToolSource): Promise<AppToolSpec[]> {
    if (source.kind === 'local') return source.tools.map(tool => toolSpec(source.app, tool))
    const response = await fetch(new URL('/api/agent-tools', source.url), { headers: { authorization: `Bearer ${source.token}` }, signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return ((await response.json()) as { tools: AppToolSpec[] }).tools
  }
}
