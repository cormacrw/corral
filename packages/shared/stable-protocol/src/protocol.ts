import { z } from 'zod'
import { telemetry } from './telemetry.ts'

// The Stable network's two protocols (D34), both JSON over WebSocket:
//
// - runner ⇄ Stable (`/runner`): a runner dials out (D1), says who it is, what
//   it takes and which apps' code it has, and sends heartbeats. Stable drains
//   and updates it. Everything an app says to its own code on the runner
//   travels inside an `app` envelope that Stable routes without reading.
// - app ⇄ Stable (`/apps`): an app's server (Factory, Docs, …) attaches,
//   hears about runners and their traffic for it, and sends to them.
//
// 6: Stable owns runners; app traffic travels in `app` envelopes (D34)
// 5 and older: the Factory server owned the runner socket directly
export const STABLE_PROTOCOL_VERSION = 6
export const RUNNER_HEARTBEAT_MS = 30_000
export const RUNNER_PATH = '/runner'
export const APPS_PATH = '/apps'
// Both ends of a socket refuse a larger message by closing the connection,
// and with it every run on that runner
export const STABLE_MAX_MESSAGE_BYTES = 100 * 1024 * 1024

// Why Stable closed a socket. `protocol` carries a StableRefusal as its
// reason, so the runner knows what to update to.
export const STABLE_CLOSE_CODES = { protocol: 4000, replaced: 4001, noHeartbeat: 4002, token: 4003 } as const

const refusalSchema = z.object({ protocol: z.number(), commit: z.string() })
export type StableRefusal = z.infer<typeof refusalSchema>

// Older servers may only send a readable protocol error
export function parseRefusal(reason: string): StableRefusal | null {
  try {
    return refusalSchema.safeParse(JSON.parse(reason)).data ?? null
  } catch {
    return null
  }
}

// An app's work in flight on a runner. Stable only counts and forwards these;
// the epoch is the app's own fencing token.
export const activeRunSchema = z.object({ runId: z.string(), leaseEpoch: z.number() })
export type ActiveRun = z.infer<typeof activeRunSchema>

// A malformed source reads as missing, as from a runner without resource-based sizing
const slotSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('explicit') }),
  z.object({ kind: z.literal('derived'), cpus: z.number().positive(), memoryBytes: z.number().positive(), slotCpus: z.number().positive(), slotMemoryBytes: z.number().positive() })
])

// What the runner has for one app: the hash of that app's runner contract and
// the app's runs it has right now
const runnerAppSchema = z.object({ toolContract: z.string(), activeRuns: z.array(activeRunSchema) })

const helloSchema = z.object({
  ...telemetry,
  type: z.literal('hello'),
  protocol: z.number(),
  runnerId: z.string().min(1),
  name: z.string(),
  commit: z.string().default('unknown').transform(commit => commit || 'unknown'),
  updateTarget: z.string().optional(),
  updateState: z.string().optional(),
  updateError: z.string().optional(),
  draining: z.boolean().optional(),
  updateRequested: z.boolean().optional(),
  autoUpdate: z.boolean().optional(),
  slotSource: slotSourceSchema.optional().catch(undefined),
  slots: z.number().optional().transform(n => n !== undefined && Number.isInteger(n) && n > 0 ? n : undefined),
  runtimes: z.array(z.string()).optional(),
  roles: z.array(z.string()).optional(),
  apps: z.record(z.string(), runnerAppSchema)
})
export type RunnerHello = z.infer<typeof helloSchema>

// Any hello, from this protocol or an older one, enough to turn it away with
// the version to update to. Never used to admit a runner.
export const anyHelloSchema = z.object({
  type: z.literal('hello'),
  protocol: z.number(),
  runnerId: z.string().min(1),
  name: z.string().default(''),
  commit: z.string().default('unknown').transform(commit => commit || 'unknown'),
  updateState: z.string().optional(),
  updateError: z.string().optional(),
  slotSource: slotSourceSchema.optional().catch(undefined),
  slots: z.number().optional().transform(n => n !== undefined && Number.isInteger(n) && n > 0 ? n : undefined),
  runtimes: z.array(z.string()).optional(),
  roles: z.array(z.string()).optional()
})
export type AnyHello = z.infer<typeof anyHelloSchema>

// An app's own message, opaque to Stable
const envelopeSchema = z.object({ type: z.literal('app'), app: z.string(), message: z.unknown() })
export type AppEnvelope = z.infer<typeof envelopeSchema>

export const runnerToStableSchema = z.discriminatedUnion('type', [
  helloSchema,
  z.object({ ...telemetry, runtimes: z.array(z.string()).optional().catch(undefined), type: z.literal('heartbeat'), sentAt: z.number().optional(), apps: z.record(z.string(), z.array(activeRunSchema)) }),
  z.object({ type: z.literal('runner.capacity'), runtimes: z.array(z.string()) }),
  z.object({ type: z.literal('runner.draining'), updateRequested: z.boolean() }),
  z.object({ type: z.literal('runner.update-status'), draining: z.boolean(), updateRequested: z.boolean(), activeRunCount: z.number(), updateState: z.string().optional(), updateError: z.string().optional() }),
  envelopeSchema
])
export type RunnerToStable = z.infer<typeof runnerToStableSchema>

export const stableToRunnerSchema = z.discriminatedUnion('type', [
  // credential: issued once, to a runner that joined with a join token; it
  // keeps it and presents it from then on
  z.object({ type: z.literal('welcome'), runnerId: z.string(), commit: z.string(), draining: z.boolean(), updateRequested: z.boolean(), apps: z.record(z.string(), z.object({ toolContractReason: z.string().nullable() })).default({}), credential: z.string().optional(), runtimeUpdates: z.boolean().optional() }),
  z.object({ type: z.literal('runner.drain'), updateRequested: z.boolean() }),
  envelopeSchema
])
export type StableToRunner = z.infer<typeof stableToRunnerSchema>

// ── app ⇄ Stable ───────────────────────────────────────────────────────────

const statusSchema = z.custom<import('./status.ts').RunnerStatus>(value => typeof value === 'object' && value !== null && Array.isArray((value as { runners?: unknown }).runners))

// Where an app's agent tools are (D37, docs/mcp.md): its /api/agent-tools
// base URL as other apps reach it, and a hash of its catalogue, so a change
// reaches everyone that lists its tools
export const toolsEntrySchema = z.object({ url: z.string(), catalogueHash: z.string() })
export type ToolsEntry = z.infer<typeof toolsEntrySchema>
export const registeredToolsSchema = toolsEntrySchema.extend({ app: z.string() })
export type RegisteredTools = z.infer<typeof registeredToolsSchema>

export const appToStableSchema = z.discriminatedUnion('type', [
  // toolContract: the hash of the app's runner contract, compared with what
  // each runner says it has for the app. Null for an app with no runner code
  // (the MCP gateway, D37), which no runner is drained for.
  z.object({ type: z.literal('app.hello'), protocol: z.number(), app: z.string(), toolContract: z.string().nullable() }),
  z.object({ type: z.literal('send'), runnerId: z.string(), message: z.unknown() }),
  // The app's own count of live runs per runner
  z.object({ type: z.literal('in-use'), counts: z.record(z.string(), z.number()) }),
  z.object({ type: z.literal('drain'), runnerId: z.string(), updateRequested: z.boolean() }),
  // The answer to runner.connected, once the app has reconciled that runner
  z.object({ type: z.literal('runner.reconciled'), runnerId: z.string(), connection: z.number() }),
  // Where this app's tools are, or null when it offers none
  z.object({ type: z.literal('app.tools'), tools: toolsEntrySchema.nullable() })
])
export type AppToStable = z.infer<typeof appToStableSchema>

export const stableToAppSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('app.welcome'), commit: z.string(), protocol: z.number() }),
  z.object({ type: z.literal('status'), status: statusSchema }),
  // The runner is held back from work until the app answers runner.reconciled
  z.object({ type: z.literal('runner.connected'), runnerId: z.string(), connection: z.number(), activeRuns: z.array(activeRunSchema) }),
  z.object({ type: z.literal('runner.heartbeat'), runnerId: z.string(), sentAt: z.number().optional(), activeRuns: z.array(activeRunSchema) }),
  z.object({ type: z.literal('runner.disconnected'), runnerId: z.string() }),
  z.object({ type: z.literal('message'), runnerId: z.string(), message: z.unknown() }),
  // Every attached app's tools, on attach and whenever they change
  z.object({ type: z.literal('tools'), apps: z.array(registeredToolsSchema) })
])
export type StableToApp = z.infer<typeof stableToAppSchema>

// Why a runner takes no new work for an app: its code for the app isn't the
// app's, or null when they match
export function toolContractReason(runner: string | undefined, app: string | null): string | null {
  if (app === null || runner === app) return null
  if (runner === undefined) return 'It has no code for this app, so it takes no work from it until it has updated.'
  return `Its agent tools (${runner}) differ from the server's (${app}), so it takes no new runs until it has updated.`
}

// Deliberately omit payloads: tool inputs and prompts can contain private data
export function protocolMessageType(value: unknown): string {
  return value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string'
    ? value.type
    : '<unknown>'
}
