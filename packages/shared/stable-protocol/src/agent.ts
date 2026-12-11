import { z } from 'zod'
import { runEventSchema } from './events.ts'

// Agent turns as a Stable service (D36, docs/reins.md §1). Any app runs an
// agent turn on a runner through these messages, inside its own `app`
// envelopes, with no runner code of its own: the runner's agent capability
// (apps/runner/src/stable/agent) runs the CLI, keeps warm sessions, checks out
// a repository read-only and serves the turn's tools, forwarding each call to
// the app. No Node here: Factory's contracts, which web imports, take
// AppToolSpec from it. The contract hash is ./agent-contract.

// The MCP server name the agent sees its tools under: mcp__corral__<tool>
export const AGENT_MCP_SERVER = 'corral'

// How long the runner waits for the app's answer to one tool call
export const AGENT_TOOL_CALL_TIMEOUT_MS = 120_000

// A tool an app offers the agent (D35): served from its JSON Schema, and each
// call forwarded to the app by name. `app` says which app owns it, for an app
// that offers other apps' tools too (Reins offers every app's).
export const appToolSpecSchema = z.object({
  app: z.string(),
  name: z.string().regex(/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  // 'maybe': the tool decides per call whether it takes a card (@corral/app-tools)
  confirm: z.enum(['never', 'always', 'maybe'])
})
export type AppToolSpec = z.infer<typeof appToolSpecSchema>

// How an agent turn ended
export const agentExitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('exited'), code: z.union([z.number(), z.null()]) }),
  z.object({ kind: z.literal('stopped'), reason: z.string().optional() }),
  z.object({ kind: z.literal('timed_out'), limitSeconds: z.number().optional() }),
  z.object({ kind: z.literal('runner_shutdown') }),
  z.object({ kind: z.literal('signalled'), signal: z.string() }),
  z.object({ kind: z.literal('rate_limited'), resetsAt: z.union([z.string(), z.null()]) }),
  z.object({ kind: z.literal('error'), message: z.string() })
])
export type AgentExit = z.infer<typeof agentExitSchema>

// Where a turn's time went: phases add up to the total, and each tool's calls
export const agentTimingsSchema = z.object({
  totalMs: z.number(),
  phases: z.array(z.object({ phase: z.string(), durationMs: z.number() })),
  tools: z.array(z.object({ tool: z.string(), count: z.number(), totalMs: z.number(), maxMs: z.number() }))
})
export type AgentTimings = z.infer<typeof agentTimingsSchema>

// Keep the CLI process alive after the turn, for the next turn with the same
// key, for idleSeconds. The key also names the turn's folders, so a resumed
// session finds the working directory it started in; idleSeconds 0 keeps the
// folders and no process.
const warmSchema = z.object({ key: z.string().min(1), idleSeconds: z.number().nonnegative() })

// `scratch`: an empty folder. `checkout`: a read-only checkout of a GitHub
// repository (owner/name) at a branch, tag or commit; anything the agent
// changes there is discarded before the next turn, and it can't push.
// eslint-disable-next-line no-control-regex -- reject ASCII control chars in git refs
const SAFE_GIT_REF = /^[^-\s\x00-\x1f\x7f~^:?*[\]\\]+$/
// `..` is refused as a path segment only: compare URLs use `base...head`
const SAFE_API_PATH = /^(?!(?:.*\/)?\.\.(?:[/?]|$))[A-Za-z0-9][\w./?=&%,:+-]*$/

const workspaceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('scratch') }),
  z.object({
    kind: z.literal('checkout'),
    repository: z.string().regex(/^[A-Za-z0-9-]+\/(?!\.\.?$)[\w.-]+$/),
    ref: z.string().regex(SAFE_GIT_REF).refine(value => !value.includes('..') && !value.includes('@{'), 'Invalid git ref')
  })
])
export type AgentWorkspace = z.infer<typeof workspaceSchema>

// Short requests outside any turn, which take no slot
const agentJobSchema = z.discriminatedUnion('kind', [
  // One call with no tools and no saved session (a conversation's title)
  z.object({ kind: z.literal('ask'), runtime: z.string(), prompt: z.string(), model: z.string().nullable(), timeoutMs: z.number().positive() }),
  // One read of GitHub's REST API with the runner's `gh` login (D8, D38):
  // GET only, so an app reads GitHub without holding a credential. `path`
  // is relative to the API root, e.g. repos/owner/name/pulls?state=all
  z.object({ kind: z.literal('github'), path: z.string().regex(SAFE_API_PATH) })
])
export type AgentJob = z.infer<typeof agentJobSchema>

const agentJobResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ask'), text: z.string() }),
  z.object({ kind: z.literal('github'), data: z.unknown() })
])
export type AgentJobResult = z.infer<typeof agentJobResultSchema>

const agentStartSchema = z.object({
  type: z.literal('agent.start'),
  // The app's id for the turn, and its fencing token: everything the runner
  // says about the turn carries both
  turnId: z.string().min(1),
  epoch: z.number(),
  runtime: z.string(),
  model: z.string().nullable(),
  prompt: z.string(),
  // Sent instead of prompt, to a fresh session, when resumeSessionId can't be resumed
  fallbackPrompt: z.string().nullable(),
  // Appended to the CLI's own; the app's instructions, skills and notes
  systemPrompt: z.string(),
  resumeSessionId: z.string().nullable(),
  warm: warmSchema.nullable(),
  workspace: workspaceSchema,
  tools: z.array(appToolSpecSchema),
  timeoutSeconds: z.number().positive()
})
export type AgentStart = z.infer<typeof agentStartSchema>

// app → runner
export const agentAppMessageSchema = z.discriminatedUnion('type', [
  agentStartSchema,
  z.object({ type: z.literal('agent.stop'), turnId: z.string(), reason: z.string() }),
  z.discriminatedUnion('ok', [
    z.object({ type: z.literal('tool.result'), callId: z.string(), ok: z.literal(true), result: z.unknown() }),
    z.object({ type: z.literal('tool.result'), callId: z.string(), ok: z.literal(false), error: z.string() })
  ]),
  z.object({ type: z.literal('job.request'), jobId: z.string(), job: agentJobSchema })
])
export type AgentAppMessage = z.infer<typeof agentAppMessageSchema>

// runner → app
export const agentRunnerMessageSchema = z.discriminatedUnion('type', [
  // The CLI started; resumeFailed: resumeSessionId couldn't be resumed, and
  // agentSessionId is the fresh session that got fallbackPrompt
  z.object({ type: z.literal('agent.started'), turnId: z.string(), epoch: z.number(), agentSessionId: z.string().nullable(), resumeFailed: z.boolean().optional() }),
  z.object({ type: z.literal('agent.events'), turnId: z.string(), epoch: z.number(), events: z.array(runEventSchema) }),
  z.object({ type: z.literal('agent.ended'), turnId: z.string(), epoch: z.number(), exit: agentExitSchema, agentSessionId: z.string().nullable(), timings: agentTimingsSchema.optional() }),
  z.object({ type: z.literal('tool.call'), turnId: z.string(), epoch: z.number(), callId: z.string(), tool: z.string(), input: z.unknown() }),
  z.discriminatedUnion('ok', [
    z.object({ type: z.literal('job.result'), jobId: z.string(), ok: z.literal(true), result: agentJobResultSchema }),
    z.object({ type: z.literal('job.result'), jobId: z.string(), ok: z.literal(false), error: z.string() })
  ])
])
export type AgentRunnerMessage = z.infer<typeof agentRunnerMessageSchema>
