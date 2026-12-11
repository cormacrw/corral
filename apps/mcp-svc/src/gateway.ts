import type { AppToolbox, AppToolContext, AppToolOutcome, AppToolSpec } from '@corral/app-tools'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import type { GatewayAuth, GatewayToken } from '@corral/mcp-tokens'

// The Corral MCP gateway (D37, docs/mcp.md §4): every app's agent tools for
// agents outside Corral, over MCP's Streamable HTTP. Each request carries a
// Corral token, checked again on every request so revoking one takes effect
// at once; the token says which toolsets its agent gets. Calls go to the
// owning app with the token as the caller. Nobody can confirm a card here,
// so a tool that always takes one isn't offered, and a call that asks for
// one is refused.

export interface McpGatewayOptions {
  toolbox: Pick<AppToolbox, 'specs' | 'call'>
  auth: GatewayAuth
  // A session unused this long is closed; its client starts a new one
  idleMs?: number
  now?: () => number
}

interface Session {
  token: GatewayToken
  transport: WebStandardStreamableHTTPServerTransport
  server: Server
  lastSeen: number
}

type ToolOutcome = Exclude<AppToolOutcome, { ok: 'confirm' }>

const DEFAULT_IDLE_MS = 60 * 60 * 1000
const MAX_SESSIONS = 256
const SESSION_HEADER = 'mcp-session-id'

export class McpGateway {
  #d: Required<McpGatewayOptions>
  #sessions = new Map<string, Session>()
  #sweep: NodeJS.Timeout

  constructor(options: McpGatewayOptions) {
    this.#d = { idleMs: DEFAULT_IDLE_MS, now: () => Date.now(), ...options }
    const interval = Math.max(1000, Math.min(this.#d.idleMs, 60_000))
    this.#sweep = setInterval(() => {
      void this.closeIdle().catch(error => console.error('Closing idle MCP sessions failed', error))
    }, interval)
    this.#sweep.unref()
  }

  get sessions(): number {
    return this.#sessions.size
  }

  // The MCP endpoint, to mount at /mcp
  routes(): Hono {
    const routes = new Hono()
    routes.all('/', async context => this.handle(context.req.raw))
    return routes
  }

  async handle(request: Request): Promise<Response> {
    let token: GatewayToken | null
    try {
      token = await this.#d.auth.authenticate(request)
    } catch (error) {
      console.error('MCP token check failed', error)
      return rpcError(500, 'Could not verify Corral token')
    }
    if (!token) return rpcError(401, 'A valid Corral token is required', { 'www-authenticate': 'Bearer' })
    const sessionId = request.headers.get(SESSION_HEADER)
    if (sessionId) {
      const session = this.#sessions.get(sessionId)
      // The spec's answer to an unknown session: start a new one
      if (!session) return rpcError(404, 'Session not found')
      if (session.token.id !== token.id) return rpcError(403, 'This session belongs to another token')
      session.lastSeen = this.#d.now()
      session.token = token
      return session.transport.handleRequest(request)
    }
    return this.#open(token, request)
  }

  async close(): Promise<void> {
    clearInterval(this.#sweep)
    await Promise.all([...this.#sessions.keys()].map(id => this.#end(id)))
  }

  // A new session: only an initialize request makes one, which the transport checks
  async #open(token: GatewayToken, request: Request): Promise<Response> {
    if (this.#sessions.size >= MAX_SESSIONS) {
      await this.closeIdle()
      if (this.#sessions.size >= MAX_SESSIONS) return rpcError(503, 'Too many active MCP sessions')
    }
    const session: Session = { token, lastSeen: this.#d.now(), server: new Server({ name: 'corral', version: '1' }, { capabilities: { tools: {} } }), transport: null! }
    session.transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        this.#sessions.set(id, session)
      },
      onsessionclosed: (id) => {
        this.#sessions.delete(id)
        void session.server.close().catch(() => {})
      }
    })
    this.#offer(session)
    let response: Response
    try {
      await session.server.connect(session.transport)
      response = await session.transport.handleRequest(request)
    } catch (error) {
      const id = session.transport.sessionId
      if (id) this.#sessions.delete(id)
      await session.transport.close().catch(() => {})
      await session.server.close().catch(() => {})
      throw error
    }
    if (!session.transport.sessionId || !this.#sessions.has(session.transport.sessionId)) {
      await session.transport.close().catch(() => {})
      await session.server.close().catch(() => {})
      return response
    }
    await this.#d.auth.opened?.(token, session.server.getClientVersion()?.name ?? null).catch((error: unknown) => {
      console.warn(`Recording an MCP session failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return response
  }

  // The token's tools as the registry lists them now, on every request, so
  // an app that registers later is there without a new session. Each tool is
  // served with its own JSON Schema; the owning app checks the input.
  #offer(session: Session): void {
    session.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: (await this.#tools(session)).map(spec => ({ name: spec.name, description: spec.description, inputSchema: { ...spec.inputSchema, type: 'object' as const } }))
    }))
    session.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: input = {} } = request.params
      const offered = (await this.#tools(session)).some(spec => spec.name === name)
      return content(offered ? await this.#call(session, name, input) : { ok: false, error: `${name} isn't one of this token's tools` })
    })
  }

  async #tools(session: Session): Promise<AppToolSpec[]> {
    return (await this.#d.toolbox.specs()).filter(spec => session.token.toolsets.includes(spec.toolset) && spec.confirm !== 'always')
  }

  async #call(session: Session, tool: string, input: Record<string, unknown>): Promise<ToolOutcome> {
    const { token } = session
    const context: AppToolContext = {
      caller: { kind: 'external', tokenId: token.id, tokenName: token.name, client: session.server.getClientVersion()?.name ?? null, sessionId: session.transport.sessionId ?? '' },
      toolsets: [...token.toolsets],
      projectId: null,
      conversationId: null,
      actor: { kind: 'external', tokenId: token.id, tokenName: token.name }
    }
    try {
      const outcome = await this.#d.toolbox.call(tool, input, context)
      if (outcome.ok === 'confirm') {
        return { ok: false, error: `${tool} needs a human to confirm it (${outcome.summary}), and an agent outside Corral can't ask for that. Do it from Corral, or ask Juno there.` }
      }
      return outcome
    } catch (error) {
      return { ok: false, error: `Corral couldn't run ${tool}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  // Run every minute; public for tests
  async closeIdle(): Promise<void> {
    const cutoff = this.#d.now() - this.#d.idleMs
    for (const [id, session] of this.#sessions) if (session.lastSeen < cutoff) await this.#end(id)
  }

  async #end(id: string): Promise<void> {
    const session = this.#sessions.get(id)
    this.#sessions.delete(id)
    await session?.transport.close().catch(() => {})
    await session?.server.close().catch(() => {})
  }
}

// A tool's outcome as MCP content: text (JSON unless it's a string), and any
// images it carries (evidence screenshots, task attachments)
function content(outcome: ToolOutcome) {
  if (!outcome.ok) return { content: [{ type: 'text' as const, text: outcome.error }], isError: true }
  const rawImages = (outcome.result as { images?: unknown } | null)?.images
  const images = Array.isArray(rawImages)
    ? rawImages.filter((image): image is { mimeType: string, dataBase64: string } =>
        typeof image === 'object' && image !== null
        && typeof (image as { mimeType?: unknown }).mimeType === 'string'
        && typeof (image as { dataBase64?: unknown }).dataBase64 === 'string')
    : []
  const rest = images.length ? { ...(outcome.result as object), images: undefined } : outcome.result
  const text = typeof rest === 'string' ? rest : JSON.stringify(rest ?? null, null, 2)
  return {
    content: [
      { type: 'text' as const, text },
      ...images.map(image => ({ type: 'image' as const, data: image.dataBase64, mimeType: image.mimeType }))
    ]
  }
}

function rpcError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }), { status, headers: { 'content-type': 'application/json', ...headers } })
}
