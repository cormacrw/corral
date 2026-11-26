import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { AppToolSpec } from '@corral/stable-protocol/agent'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'
import { errorText } from './util.ts'

// The per-run MCP server (architecture.md, "Per-run MCP server for agent
// tools"). One HTTP listener on the loopback interface; each run gets a
// secret path. The agent only ever sees the tools its route lists, and every
// call goes to the route's handler, which forwards it to the app.

export type ToolOutcome =
  | { ok: true, result: unknown }
  | { ok: false, error: string }

export type ToolHandler = (tool: string, input: Record<string, unknown>) => Promise<ToolOutcome>

export interface ServedTool {
  name: string
  description: string
  inputSchema: z.ZodRawShape
  // JSON indentation of its results; undefined sends them compact
  indent?: number | undefined
}

export interface ToolRoute {
  // The MCP server's name, which the agent's tool names carry
  server: string
  tools: readonly ServedTool[]
  handler: ToolHandler
  // Why a tool the route doesn't list can't be called, when the app can say
  // better than the SDK's "not found"
  refuse?: (tool: string) => string | null
}

// Tool results may carry images (evidence screenshots, task attachments)
interface ImageResult {
  images?: { mimeType: string, dataBase64: string }[]
}

export class ToolServer {
  #http: Server | null = null
  #routes = new Map<string, ToolRoute>()
  #port = 0

  async start(): Promise<void> {
    this.#http = createServer((req, res) => void this.#handle(req, res))
    await new Promise<void>((resolve, reject) => {
      this.#http!.once('error', reject)
      // Loopback only: the agent runs on this machine (D12)
      this.#http!.listen(0, '127.0.0.1', () => resolve())
    })
    this.#port = (this.#http.address() as AddressInfo).port
  }

  // An agent's MCP client can hold a connection open (its notification
  // stream), and close() alone would wait for it
  async close(): Promise<void> {
    const http = this.#http
    if (!http) return
    const closed = new Promise<void>(resolve => http.close(() => resolve()))
    http.closeAllConnections()
    await closed
  }

  url(secret: string): string {
    return `http://127.0.0.1:${this.#port}/runs/${secret}`
  }

  // Serves the route at a secret path until the returned function is called
  serve(secret: string, route: ToolRoute): () => void {
    this.#routes.set(secret, route)
    return () => this.#routes.delete(secret)
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const secret = /^\/runs\/([A-Za-z0-9_-]+)$/.exec(req.url ?? '')?.[1]
    const route = secret ? this.#routes.get(secret) : undefined
    if (!route) {
      res.writeHead(404).end()
      return
    }
    try {
      await this.#serve(route, req, res)
    } catch (error) {
      // This runs detached, so nothing above catches it: a client that drops
      // mid-request must not take the runner down
      if (!res.headersSent) res.writeHead(500).end(error instanceof Error ? error.message : 'MCP error')
    }
  }

  async #serve(route: ToolRoute, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = req.method === 'POST' ? await readJson(req) : undefined
    if (body === null) {
      res.writeHead(400).end()
      return
    }
    const call = body as { id?: unknown, method?: unknown, params?: { name?: unknown } } | undefined
    const name = call?.method === 'tools/call' ? String(call.params?.name) : null
    const refusal = name && !route.tools.some(tool => tool.name === name) ? route.refuse?.(name) ?? null : null
    if (refusal) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: call!.id, result: toolContent({ ok: false, error: refusal }, 2) }))
      return
    }
    // Stateless: a fresh server per request, so a resumed agent process can
    // initialise again without a session clash
    const server = new McpServer({ name: route.server, version: '1' })
    for (const tool of route.tools) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.inputSchema }, async (input: Record<string, unknown>) => {
        const outcome = await route.handler(tool.name, input).catch((error: unknown): ToolOutcome => ({ ok: false, error: errorText(error) }))
        return toolContent(outcome, tool.indent)
      })
    }
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }
}

// An app's tool, served from its JSON Schema (D35). A schema zod can't
// rebuild takes any object, and the owning app checks it.
export function appTool(spec: AppToolSpec): ServedTool {
  return { name: spec.name, description: spec.description, inputSchema: inputShape(spec.inputSchema), indent: 2 }
}

function inputShape(schema: Record<string, unknown>): z.ZodRawShape {
  try {
    const rebuilt = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0])
    if (rebuilt instanceof z.ZodObject) return rebuilt.shape
  } catch {
    // Falls through to any object
  }
  return {}
}

// Null when the body isn't JSON
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return null
  }
}

export function toolContent(outcome: ToolOutcome, indent: number | undefined) {
  if (!outcome.ok) return { content: [{ type: 'text' as const, text: outcome.error }], isError: true }
  const images = (outcome.result as ImageResult | null)?.images ?? []
  const rest = images.length > 0 ? { ...(outcome.result as object), images: undefined } : outcome.result
  const text = typeof rest === 'string' ? rest : JSON.stringify(rest, null, indent)
  return {
    content: [
      { type: 'text' as const, text },
      ...images.map(image => ({ type: 'image' as const, data: image.dataBase64, mimeType: image.mimeType }))
    ]
  }
}
