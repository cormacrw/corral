import { z } from 'zod'

// What Settings → MCP sends (D37); the rest of ./mcp.ts is web-safe without zod
export const createMcpTokenInput = z.object({
  name: z.string().trim().min(1).max(80),
  toolsets: z.array(z.string().regex(/^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/)).min(1)
})
export type CreateMcpTokenInput = z.infer<typeof createMcpTokenInput>
