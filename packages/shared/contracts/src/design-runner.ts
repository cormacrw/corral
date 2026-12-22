import { agentExitSchema } from '@corral/stable-protocol/agent'
import { runEventSchema } from '@corral/stable-protocol/events'
import { z } from 'zod'
import { designDeclarationSchema } from './design.ts'

// D41. Stable routes these messages inside the design app envelope.
export const DESIGN_APP = 'design'
const id = z.string().min(1)
const checkout = {
  repository: z.string().regex(/^[A-Za-z0-9-]+\/(?!\.\.?$)[\w.-]+$/),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  timeoutSeconds: z.int().positive()
}
const lease = { sessionId: id, turnId: id, epoch: z.int().positive() }

export const designJobSchema = z.discriminatedUnion('kind', [
  // Disposable checkout. Only the latest placed build can upload.
  z.object({
    kind: z.literal('catalog_build'), buildId: id, ...checkout,
    declaration: designDeclarationSchema
  }),
  // The session owns the writable checkout and the warm CLI process.
  z.object({
    kind: z.literal('session_turn'), ...lease, ...checkout,
    branch: z.string().regex(/^design\/session-[\w-]+$/),
    declaration: designDeclarationSchema.nullable(),
    runtime: id, model: z.string().nullable(), systemPrompt: z.string(), prompt: id,
    resumeSessionId: id.nullable(), fallbackPrompt: z.string().nullable(),
    idleSeconds: z.int().nonnegative()
  }).refine(job => job.branch === `design/session-${job.sessionId}`, 'Branch must belong to the leased session'),
  // Screenshots of a version being frozen: each covered story's viewer page
  // from the frozen bundle, served on the runner and opened with
  // agent-browser. Nothing is checked out or pushed.
  z.object({
    kind: z.literal('version_freeze'), freezeId: id, timeoutSeconds: z.int().positive(),
    bundle: z.object({ dataBase64: z.base64().min(1) }),
    stories: z.array(z.object({ componentId: id, storyId: id, path: id })).min(1)
  })
])
export type DesignJob = z.infer<typeof designJobSchema>

export const designAppMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('job.request'), job: designJobSchema }),
  z.object({ type: z.literal('turn.stop'), ...lease, reason: z.string() }),
  z.object({ type: z.literal('push.permission'), ...lease, commit: checkout.commit, allowed: z.boolean() })
])
export type DesignAppMessage = z.infer<typeof designAppMessageSchema>

// Upload the tar itself. Design checks the archive and catalog.json and
// computes the blob digest. A failed rebuild leaves the last preview intact.
const buildResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('succeeded'), bundle: z.object({ dataBase64: z.base64().min(1) }), log: z.string() }),
  z.object({ status: z.literal('failed'), error: id, log: z.string() })
])
export const designJobResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('catalog_build'), buildId: id, build: buildResult }),
  z.object({
    kind: z.literal('session_turn'), ...lease,
    agentSessionId: id.nullable(), exit: agentExitSchema,
    transcript: z.array(runEventSchema),
    outcome: z.object({ kind: z.enum(['completed', 'stuck', 'failed', 'stopped']), summary: z.string() }),
    commit: checkout.commit.nullable(), build: buildResult.nullable(),
    touched: z.array(z.object({ componentId: id, storyId: id, change: z.enum(['added', 'changed']) }))
  }),
  z.object({
    kind: z.literal('version_freeze'), freezeId: id,
    capture: z.discriminatedUnion('status', [
      // One PNG per story asked for
      z.object({ status: z.literal('succeeded'), screenshots: z.array(z.object({ componentId: id, storyId: id, dataBase64: z.base64().min(1) })) }),
      z.object({ status: z.literal('failed'), error: id })
    ])
  })
])
export type DesignJobResult = z.infer<typeof designJobResultSchema>

export const designRunnerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('turn.events'), ...lease, events: z.array(runEventSchema) }),
  z.object({ type: z.literal('turn.rebuilding'), ...lease }),
  z.object({ type: z.literal('push.request'), ...lease, commit: checkout.commit }),
  // Every session whose writable worktree is on this runner, on welcome and
  // whenever one is added, so placement can prefer it (D41)
  z.object({ type: z.literal('session.worktrees'), sessionIds: z.array(id) }),
  z.object({ type: z.literal('job.result'), result: designJobResultSchema })
])
export type DesignRunnerMessage = z.infer<typeof designRunnerMessageSchema>
