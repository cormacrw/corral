import { Hono } from 'hono'
import { z } from 'zod'

// The agent tools each app in Corral offers the Plan agent (D35). An app
// publishes a catalogue: each tool's name, description, input as JSON Schema,
// and whether a human must confirm it. The agent is offered every app's tools;
// a call goes back to the app that owns the tool. Apps never see each other's
// code, only these specs.
//
// Confirmation. A tool's `confirm` says when a human has to agree first:
// - 'never': it acts when called.
// - 'always': an unconfirmed call acts on nothing and comes back as
//   `{ ok: 'confirm', summary, prepared }`, what a card shows the human. The
//   card's Confirm calls the tool again with the same input and context,
//   `confirmed: true` and the card's `prepared`.
// - 'maybe': the tool decides per call. Its `card` returns the card when this
//   call needs one (a change that lowers a gate, say) and null when it acts
//   straight away; a card is confirmed as for 'always'.
// `prepared` is the tool's own and opaque to everyone else: whoever shows the
// card keeps it and sends it back unchanged. A tool uses it to bind the
// confirmation to what the card was about, e.g. the task it names, and its
// `run` refuses a confirmed call whose `prepared` no longer matches what the
// call would do now.

export type ToolConfirm = 'never' | 'always' | 'maybe'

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

// What a confirm card says, and what binds it to its target
export interface ToolCard {
  summary: string
  prepared?: unknown
}

export type AppToolOutcome =
  | { ok: true, result: unknown }
  | { ok: false, error: string }
  // A call that needs confirming: what the card says, and what Confirm sends back
  | { ok: 'confirm', summary: string, prepared?: unknown }

// The call as made: its input before parsing, and whether it confirms a card
export interface ToolCallInfo {
  raw: unknown
  confirmed: boolean
  // The card's `prepared`, on a confirmed call
  prepared: unknown
}

export interface AppTool<Input extends z.ZodObject = z.ZodObject> {
  name: string
  description: string
  input: Input
  confirm: ToolConfirm
  // What a confirm card says the call will do ('always' tools without `card`)
  summary?(input: z.output<Input>, context: AppToolContext): string | Promise<string>
  // The card for this call: required for 'maybe', optional for 'always'
  // (which falls back to `summary`). Null: this call acts without one.
  card?(input: z.output<Input>, context: AppToolContext, call: ToolCallInfo): Promise<ToolCard | null>
  run(input: z.output<Input>, context: AppToolContext, call: ToolCallInfo): Promise<unknown>
}

export function defineTool<Input extends z.ZodObject>(tool: AppTool<Input>): AppTool {
  return tool as unknown as AppTool
}

export const APP_TOOL_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/

export function toolSpec(app: string, tool: AppTool): AppToolSpec {
  // What the agent sends, so a field the tool transforms is described as given
  const inputSchema = z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>
  delete inputSchema.$schema
  return { app, name: tool.name, description: tool.description, inputSchema, confirm: tool.confirm }
}

const callSchema = z.object({
  tool: z.string(),
  input: z.unknown(),
  context: z.object({ conversationId: z.string(), projectId: z.string().nullable(), actor: z.unknown() }),
  confirmed: z.boolean().default(false),
  prepared: z.unknown().optional()
})
export type AppToolCall = z.input<typeof callSchema>

// Runs one call against an app's own tools: validates the input, asks for a
// card when the call needs confirming, and turns failures into words
export async function callTool(tools: readonly AppTool[], call: AppToolCall): Promise<AppToolOutcome> {
  const parsed = callSchema.parse(call)
  const tool = tools.find(t => t.name === parsed.tool)
  if (!tool) return { ok: false, error: `No tool named ${parsed.tool}` }
  const input = tool.input.safeParse(parsed.input ?? {})
  if (!input.success) return { ok: false, error: `${tool.name} was not called: ${z.prettifyError(input.error)}` }
  const context = parsed.context as AppToolContext
  const info: ToolCallInfo = { raw: parsed.input ?? {}, confirmed: parsed.confirmed, prepared: parsed.prepared }
  try {
    if (tool.confirm !== 'never' && !parsed.confirmed) {
      const card = tool.card
        ? await tool.card(input.data, context, info)
        : tool.confirm === 'always' ? { summary: await tool.summary?.(input.data, context) ?? `Run ${tool.name}` } : null
      if (card) return { ok: 'confirm', summary: card.summary, ...(card.prepared !== undefined && { prepared: card.prepared }) }
      if (tool.confirm === 'always') throw new Error(`${tool.name} always takes a confirm card but gave none`)
    }
    return { ok: true, result: await tool.run(input.data, context, info) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// An app's catalogue over HTTP, at <app>/api/agent-tools (GET lists, POST
// /call calls), for the app token every Corral app shares. Without a token
// every request is refused. The tools may be given lazily, for an app whose
// services only exist once it serves requests.
export function appToolRoutes(app: string, tools: readonly AppTool[] | (() => readonly AppTool[]), token: string | undefined): Hono {
  const list = typeof tools === 'function' ? tools : () => tools
  const routes = new Hono()
  routes.use('*', async (context, next) => {
    if (!token || context.req.header('authorization') !== `Bearer ${token}`) return context.json({ error: 'unauthorized' }, 401)
    await next()
  })
  routes.get('/', context => context.json({ app, tools: list().map(tool => toolSpec(app, tool)) }))
  routes.post('/call', async context => context.json(await callTool(list(), await context.req.json() as AppToolCall)))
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

  // A confirmed call sends the card's `prepared` back
  async call(name: string, input: unknown, context: AppToolContext, confirmed = false, prepared?: unknown): Promise<AppToolOutcome> {
    const spec = await this.spec(name)
    const source = spec && this.#sources.find(s => s.app === spec.app)
    if (!spec || !source) return { ok: false, error: `No tool named ${name}` }
    const call: AppToolCall = { tool: name, input, context, confirmed, ...(prepared !== undefined && { prepared }) }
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
