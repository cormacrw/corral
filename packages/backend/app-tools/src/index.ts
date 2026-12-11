import { Hono } from 'hono'
import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

// Extracts the token from an RFC 7235 Bearer header (case-insensitive scheme)
export function parseBearerHeader(header: string | undefined | null): string | null {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match ? match[1]!.trim() || null : null
}

// Compares an Authorization header's Bearer token against a shared secret in constant time
export function bearerTokenMatches(header: string | undefined | null, token: string): boolean {
  const bearer = parseBearerHeader(header)
  if (!bearer) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(bearer), digest(token))
}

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
//
// Toolsets and callers (D37, docs/mcp.md). Every tool belongs to a toolset,
// `<app>.<area>`. Whoever offers tools to an agent decides which toolsets it
// gets, and says so in each call's context; the owning app refuses a tool
// outside them. Each call also names its caller: a run, vouched for by the
// app that started it after checking its lease, or an agent outside Corral,
// vouched for by the MCP gateway.

export type ToolConfirm = 'never' | 'always' | 'maybe'

export interface AppToolSpec {
  app: string
  // Unique across Corral: an app other than Factory prefixes its own, e.g. stable_list_machines
  name: string
  description: string
  inputSchema: Record<string, unknown>
  confirm: ToolConfirm
  toolset: string
}

export const TOOLSET_NAME = /^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/

const callerSchema = z.discriminatedUnion('kind', [
  // A run on a runner: Reins' turn, Factory's developer run, a librarian's turn
  z.object({ kind: z.literal('run'), app: z.string(), runId: z.string(), role: z.string() }),
  // An agent outside Corral, through the MCP gateway
  z.object({ kind: z.literal('external'), tokenId: z.string(), tokenName: z.string(), client: z.string().nullable(), sessionId: z.string() })
])
export type ToolCaller = z.infer<typeof callerSchema>

const contextSchema = z.object({
  caller: callerSchema,
  // The toolsets this caller was given
  toolsets: z.array(z.string()),
  projectId: z.string().nullable(),
  // The Reins conversation the call is made in, if any
  conversationId: z.string().nullable(),
  // Who acts, for the owning app's audit: the agent, or the human confirming its card
  actor: z.unknown()
})

export type AppToolContext = z.infer<typeof contextSchema>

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
  toolset: string
  // What a confirm card says the call will do ('always' tools without `card`)
  summary?(input: z.output<Input>, context: AppToolContext): string | Promise<string>
  // The card for this call: required for 'maybe', optional for 'always'
  // (which falls back to `summary`). Null: this call acts without one.
  card?(input: z.output<Input>, context: AppToolContext, call: ToolCallInfo): Promise<ToolCard | null>
  run(input: z.output<Input>, context: AppToolContext, call: ToolCallInfo): Promise<unknown>
}

export function defineTool<Input extends z.ZodObject>(tool: AppTool<Input>): AppTool {
  if (!APP_TOOL_NAME.test(tool.name)) throw new Error(`Tool name must be snake_case, got "${tool.name}"`)
  if (!TOOLSET_NAME.test(tool.toolset)) throw new Error(`${tool.name}'s toolset must be <app>.<area>, got "${tool.toolset}"`)
  if (tool.confirm === 'maybe' && !tool.card) throw new Error(`${tool.name} has confirm: "maybe" and requires a card() handler`)
  return tool as unknown as AppTool
}

export const APP_TOOL_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/

export function toolSpec(app: string, tool: AppTool): AppToolSpec {
  // What the agent sends, so a field the tool transforms is described as given
  const inputSchema = z.toJSONSchema(tool.input, { io: 'input' }) as Record<string, unknown>
  delete inputSchema.$schema
  return { app, name: tool.name, description: tool.description, inputSchema, confirm: tool.confirm, toolset: tool.toolset }
}

const callSchema = z.object({
  tool: z.string(),
  input: z.unknown(),
  context: contextSchema,
  confirmed: z.boolean().default(false),
  prepared: z.unknown().optional()
})
export type AppToolCall = z.input<typeof callSchema>

// One call as its app saw it, for an app that logs who calls what (the
// living wiki audits its queries this way)
export interface ToolCallRecord {
  tool: string
  toolset: string | null
  input: unknown
  context: AppToolContext
  confirmed: boolean
  outcome: AppToolOutcome
  ms: number
}

export interface ToolHooks {
  // After every call the app answers, refused ones included. A hook that
  // throws doesn't change the outcome.
  onCall?(record: ToolCallRecord): void | Promise<void>
}

// Runs one call against an app's own tools: checks the caller was given the
// tool's toolset, validates the input, asks for a card when the call needs
// confirming, and turns failures into words
export async function callTool(tools: readonly AppTool[], call: AppToolCall, hooks: ToolHooks = {}): Promise<AppToolOutcome> {
  const started = performance.now()
  const parsed = callSchema.safeParse(call)
  if (!parsed.success) return { ok: false, error: `The call was malformed: ${z.prettifyError(parsed.error)}` }
  const { context } = parsed.data
  const tool = tools.find(t => t.name === parsed.data.tool)
  const outcome = await run(tool, parsed.data)
  if (hooks.onCall) {
    const record: ToolCallRecord = { tool: parsed.data.tool, toolset: tool?.toolset ?? null, input: parsed.data.input ?? {}, context, confirmed: parsed.data.confirmed, outcome, ms: Math.round(performance.now() - started) }
    try {
      await hooks.onCall(record)
    } catch (error) {
      console.warn(`Recording a call of ${record.tool} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return outcome
}

async function run(tool: AppTool | undefined, call: z.output<typeof callSchema>): Promise<AppToolOutcome> {
  if (!tool) return { ok: false, error: `No tool named ${call.tool}` }
  const { context } = call
  if (!context.toolsets.includes(tool.toolset)) return { ok: false, error: `${tool.name} isn't one of this caller's tools (it is in ${tool.toolset})` }
  const input = tool.input.safeParse(call.input ?? {})
  if (!input.success) return { ok: false, error: `${tool.name} was not called: ${z.prettifyError(input.error)}` }
  const info: ToolCallInfo = { raw: call.input ?? {}, confirmed: call.confirmed, prepared: call.prepared }
  try {
    if (tool.confirm !== 'never' && !call.confirmed) {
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
export function appToolRoutes(app: string, tools: readonly AppTool[] | (() => readonly AppTool[]), token: string | undefined, hooks: ToolHooks = {}): Hono {
  const list = typeof tools === 'function' ? tools : () => tools
  const routes = new Hono()
  routes.use('*', async (context, next) => {
    if (!token || !bearerTokenMatches(context.req.header('authorization'), token)) return context.json({ error: 'unauthorized' }, 401)
    await next()
  })
  routes.get('/', context => context.json({ app, tools: list().map(tool => toolSpec(app, tool)) }))
  routes.post('/call', async (context) => {
    let body: AppToolCall
    try {
      body = await context.req.json() as AppToolCall
    } catch {
      return context.json<AppToolOutcome>({ ok: false, error: 'Invalid JSON body' }, 400)
    }
    return context.json(await callTool(list(), body, hooks))
  })
  return routes
}

// A short hash of an app's catalogue, for the registry: it changes when any
// tool's name, description, input, confirm rule or toolset does
export function catalogueHash(app: string, tools: readonly AppTool[]): string {
  return createHash('sha256').update(JSON.stringify(tools.map(tool => toolSpec(app, tool)))).digest('hex').slice(0, 16)
}

// Every app's tools as Stable's registry lists them (D37): each app's base
// URL, where it serves /api/agent-tools. Stable's hub and an app's link to
// it both offer this (ToolRegistry in @corral/stable).
export interface RegisteredToolSource {
  app: string
  url: string
  catalogueHash: string
}

export interface ToolRegistryView {
  tools(): RegisteredToolSource[]
  onTools(listener: (apps: RegisteredToolSource[]) => void): () => void
}

// Where an app's tools are: in this process, or another app's server
export type ToolSource =
  | { kind: 'local', app: string, tools: readonly AppTool[], hooks?: ToolHooks }
  | { kind: 'remote', app: string, url: string, token: string }

const CATALOGUE_TTL_MS = 60_000
// A catalogue missing an app that didn't answer is kept briefly, so a down
// app isn't waited on for every lookup but is tried again soon
const PARTIAL_CATALOGUE_TTL_MS = 10_000
const REMOTE_TIMEOUT_MS = 120_000

// Every app's tools, for whoever offers them to an agent. Its sources are the
// ones it was given, and every other app Stable's registry lists once it
// follows one. A catalogue is cached for a minute, or until the registry
// says an app's tools changed; an app that can't be reached is left out
// rather than failing the turn.
export class AppToolbox {
  #sources: ToolSource[]
  #registered: ToolSource[] = []
  #registeredKey = '[]'
  #cache: { at: number, ttl: number, specs: AppToolSpec[] } | null = null
  #loading: { generation: number, promise: Promise<AppToolSpec[]> } | null = null
  // Counts source changes, so a listing started before one isn't cached after it
  #generation = 0

  constructor(sources: ToolSource[] = []) {
    this.#sources = sources
  }

  add(source: ToolSource): void {
    this.#sources.push(source)
    this.#cache = null
    this.#generation++
  }

  // Takes every app the registry lists, now and as it changes, calling each
  // with the app token. Apps given explicitly keep their own source.
  follow(registry: ToolRegistryView, token: string): () => void {
    const apply = (apps: RegisteredToolSource[]) => {
      const sorted = [...apps].sort((a, b) => a.app.localeCompare(b.app))
      const key = JSON.stringify(sorted.map(app => [app.app, app.url, app.catalogueHash]))
      if (key === this.#registeredKey) return
      this.#registeredKey = key
      this.#registered = sorted.map(app => ({ kind: 'remote', app: app.app, url: app.url, token }))
      this.#cache = null
      this.#generation++
    }
    apply(registry.tools())
    return registry.onTools(apply)
  }

  #all(): ToolSource[] {
    const given = new Set(this.#sources.map(source => source.app))
    return [...this.#sources, ...this.#registered.filter(source => !given.has(source.app))]
  }

  async specs(): Promise<AppToolSpec[]> {
    if (this.#cache && Date.now() - this.#cache.at < this.#cache.ttl) return this.#cache.specs
    const generation = this.#generation
    if (this.#loading?.generation === generation) return this.#loading.promise
    const promise = (async () => {
      let partial = false
      const lists = await Promise.all(this.#all().map(source => this.#catalogue(source).catch((error: unknown) => {
        partial = true
        console.warn(`${source.app}'s agent tools are unavailable: ${error instanceof Error ? error.message : String(error)}`)
        return []
      })))
      const specs = lists.flat()
      if (generation === this.#generation) this.#cache = { at: Date.now(), ttl: partial ? PARTIAL_CATALOGUE_TTL_MS : CATALOGUE_TTL_MS, specs }
      return specs
    })()
    const entry = { generation, promise }
    this.#loading = entry
    try {
      return await promise
    } finally {
      if (this.#loading === entry) this.#loading = null
    }
  }

  // Every toolset on offer, for a caller given all of them (Reins' Juno)
  async toolsets(): Promise<string[]> {
    return [...new Set((await this.specs()).map(spec => spec.toolset))]
  }

  async spec(name: string): Promise<AppToolSpec | null> {
    return (await this.specs()).find(spec => spec.name === name) ?? null
  }

  // A confirmed call sends the card's `prepared` back
  async call(name: string, input: unknown, context: AppToolContext, confirmed = false, prepared?: unknown): Promise<AppToolOutcome> {
    const spec = await this.spec(name)
    const source = spec && this.#all().find(s => s.app === spec.app)
    if (!spec || !source) return { ok: false, error: `No tool named ${name}` }
    const call: AppToolCall = { tool: name, input, context, confirmed, ...(prepared !== undefined && { prepared }) }
    if (source.kind === 'local') return callTool(source.tools, call, source.hooks)
    try {
      const response = await fetch(new URL('/api/agent-tools/call', source.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'authorization': `Bearer ${source.token}` },
        body: JSON.stringify(call),
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
      })
      if (!response.ok) return { ok: false, error: `${spec.app} refused the call (${response.status})` }
      return await response.json() as AppToolOutcome
    } catch (error) {
      return { ok: false, error: `${spec.app} could not answer the call: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  async #catalogue(source: ToolSource): Promise<AppToolSpec[]> {
    if (source.kind === 'local') return source.tools.map(tool => toolSpec(source.app, tool))
    const response = await fetch(new URL('/api/agent-tools', source.url), { headers: { authorization: `Bearer ${source.token}` }, signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return ((await response.json()) as { tools: AppToolSpec[] }).tools
  }
}
