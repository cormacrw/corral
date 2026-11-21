import { z } from 'zod'

// What an agent did, in the runtime-neutral shape apps store and show
// (agent-runtime-and-auth.md rule 7). The runner's adapters turn each CLI's
// own output into these.
export const runEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('system'), text: z.string() }),
  z.object({ type: z.literal('message'), text: z.string() }),
  z.object({ type: z.literal('thinking'), text: z.string() }),
  // Tool inputs are runtime-specific JSON, validated by the tool boundary.
  z.object({ type: z.literal('tool_call'), id: z.string(), tool: z.string(), input: z.unknown() }),
  z.object({ type: z.literal('tool_result'), id: z.string(), output: z.string(), isError: z.boolean() }),
  // Only Claude reports cache writes
  z.object({ type: z.literal('usage'), inputTokens: z.number(), cacheWriteTokens: z.number().optional(), cacheReadTokens: z.number(), outputTokens: z.number() })
])
export type RunEvent = z.infer<typeof runEventSchema>
