import { z } from 'zod'

// The MCP server the runner serves each agent's Corral tools on. Agent CLIs
// name its tools mcp__<server>__<tool> in their transcripts.
export const CORRAL_MCP_SERVER = 'corral'

const PREFIX = `mcp__${CORRAL_MCP_SERVER}__`

// A transcript's tool name without the Corral server's prefix
export function corralToolName(tool: string): string {
  return tool.startsWith(PREFIX) ? tool.slice(PREFIX.length) : tool
}

// ── The Corral MCP gateway, for agents outside Corral (D37, docs/mcp.md) ──

// A token as Settings → MCP lists it. Its secret is shown once, on creation,
// and only its hash is kept.
export interface McpToken {
  id: string
  name: string
  // The secret's last characters, to tell tokens apart
  hint: string
  toolsets: string[]
  createdAt: string
  lastUsedAt: string | null
  // The client that last opened a session with it, as it named itself
  lastClient: string | null
}

// A toolset a token can grant: an app's tools that work outside Corral
export interface McpToolset {
  toolset: string
  app: string
  tools: { name: string, description: string }[]
}

export interface McpSettings {
  // Where clients connect, when this Corral knows (CORRAL_MCP_URL)
  url: string | null
  toolsets: McpToolset[]
}

export interface CreatedMcpToken {
  token: McpToken
  // Shown once
  secret: string
}

export const createMcpTokenInput = z.object({
  name: z.string().trim().min(1).max(80),
  toolsets: z.array(z.string().regex(/^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/)).min(1)
})
export type CreateMcpTokenInput = z.infer<typeof createMcpTokenInput>
