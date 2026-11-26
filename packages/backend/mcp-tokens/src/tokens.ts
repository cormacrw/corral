import type { AppToolbox } from '@corral/app-tools'
import { ApiFailure, FACTORY_ACT_TOOLSET, type CreatedMcpToken, type CreateMcpTokenInput, type McpSettings, type McpToken, type McpToolset } from '@corral/contracts'
import { schema, type Database } from '@corral/db'
import { asc, eq } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'

// A token as the gateway sees it once it's checked
export interface GatewayToken {
  id: string
  name: string
  toolsets: readonly string[]
}

// Checks a request's Corral token (Authorization: Bearer …). The Cloudflare
// Access service token is Cloudflare's to check, before a request gets here.
export interface GatewayAuth {
  authenticate(request: Request): Promise<GatewayToken | null>
  // A session opened, by the client named here, for Settings to show
  opened?(token: GatewayToken, client: string | null): Promise<void>
}

const { mcpTokens } = schema

// Tokens for agents outside Corral (D37, docs/mcp.md): made, listed and
// revoked in Settings → MCP (through the Factory server), and checked on every
// gateway request, wherever the gateway runs. They're in the shared `corral`
// schema, so both open the same table. Only the
// secret's hash is kept, so a lost secret means a new token.

// Toolsets a token can't be given, because their tools refuse outside callers
const NOT_OUTSIDE = new Set([FACTORY_ACT_TOOLSET])
const SECRET_PREFIX = 'corral_'
// A session opening at most this often updates a token's last use
const TOUCH_MS = 60_000

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')

type Row = typeof mcpTokens.$inferSelect

function toToken(row: Row): McpToken {
  return { id: row.id, name: row.name, hint: row.hint, toolsets: row.toolsets, createdAt: row.createdAt.toISOString(), lastUsedAt: row.lastUsedAt?.toISOString() ?? null, lastClient: row.lastClient }
}

export class McpTokens implements GatewayAuth {
  #db: Database
  #toolbox: Pick<AppToolbox, 'specs'>
  #url: string | null
  #now: () => Date

  constructor(deps: { db: Database, toolbox: Pick<AppToolbox, 'specs'>, url: string | null, now?: () => Date }) {
    this.#db = deps.db
    this.#toolbox = deps.toolbox
    this.#url = deps.url
    this.#now = deps.now ?? (() => new Date())
  }

  async settings(): Promise<McpSettings> {
    return { url: this.#url, toolsets: await this.toolsets() }
  }

  // What a token can grant: every app's toolsets but those that refuse
  // outside callers, without the tools that always take a card
  async toolsets(): Promise<McpToolset[]> {
    const sets = new Map<string, McpToolset>()
    for (const spec of await this.#toolbox.specs()) {
      if (NOT_OUTSIDE.has(spec.toolset) || spec.confirm === 'always') continue
      const set = sets.get(spec.toolset) ?? { toolset: spec.toolset, app: spec.app, tools: [] }
      set.tools.push({ name: spec.name, description: spec.description })
      sets.set(spec.toolset, set)
    }
    return [...sets.values()].sort((a, b) => a.toolset.localeCompare(b.toolset))
  }

  async list(): Promise<McpToken[]> {
    return (await this.#db.select().from(mcpTokens).orderBy(asc(mcpTokens.createdAt))).map(toToken)
  }

  async create(input: CreateMcpTokenInput): Promise<CreatedMcpToken> {
    const offered = new Set((await this.toolsets()).map(set => set.toolset))
    const unknown = input.toolsets.filter(toolset => !offered.has(toolset))
    if (unknown.length) throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['toolsets'], message: `Not a toolset a token can grant: ${unknown.join(', ')}` }] })
    const secret = `${SECRET_PREFIX}${randomBytes(32).toString('base64url')}`
    const [row] = await this.#db.insert(mcpTokens).values({ name: input.name, secretHash: hash(secret), hint: secret.slice(-4), toolsets: [...new Set(input.toolsets)] }).returning()
    return { token: toToken(row!), secret }
  }

  async revoke(id: string): Promise<void> {
    const deleted = await this.#db.delete(mcpTokens).where(eq(mcpTokens.id, id)).returning({ id: mcpTokens.id })
    if (!deleted.length) throw new ApiFailure(404, { code: 'not_found' })
  }

  // ── GatewayAuth ─────────────────────────────────────────────────────

  async authenticate(request: Request): Promise<GatewayToken | null> {
    const header = request.headers.get('authorization')
    const secret = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null
    if (!secret?.startsWith(SECRET_PREFIX)) return null
    const [row] = await this.#db.select().from(mcpTokens).where(eq(mcpTokens.secretHash, hash(secret)))
    return row ? { id: row.id, name: row.name, toolsets: row.toolsets } : null
  }

  async opened(token: GatewayToken, client: string | null): Promise<void> {
    const now = this.#now()
    const [row] = await this.#db.select({ lastUsedAt: mcpTokens.lastUsedAt, lastClient: mcpTokens.lastClient }).from(mcpTokens).where(eq(mcpTokens.id, token.id))
    if (!row || (row.lastClient === client && row.lastUsedAt && now.getTime() - row.lastUsedAt.getTime() < TOUCH_MS)) return
    await this.#db.update(mcpTokens).set({ lastUsedAt: now, lastClient: client }).where(eq(mcpTokens.id, token.id))
  }
}
