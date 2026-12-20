import { PLAN_APPROVAL_TARGETS, type ReviewMode, type PlanChange, type PlanStatus, type TaskPriority, type TaskStatus, type TaskType } from '@corral/core'
import { z } from 'zod'
import type { AgentRuntime } from '@corral/core'
import { agentRuntime } from './agent-runtimes.ts'

// ── Plan (D9, design/plan.md) ─────────────────────────────────────────────

export interface PlanSession {
  parentSessionId?: string | null
  id: string
  projectId: string | null
  title: string
  // The PM's runtime (D18), e.g. 'claude-code' or 'codex'. Locked once the
  // session has messages.
  runtime: AgentRuntime
  model: string | null
  preview: string
  unread: boolean
  // True once its plan is approved, until the human sends another message
  closed: boolean
  // What the human has to do here, if anything
  status: 'needs_approval' | 'question' | 'failed' | 'none'
  // Set while a PM turn is running
  activeRunId: string | null
  createdAt: string
  updatedAt: string
}

// What a plan message says, by role and kind. Only PM questions carry a
// recommendation or options, and only when the PM gave them.
const plainPlanMessage = { text: z.string(), recommendation: z.null().default(null), options: z.null().default(null) }
export const planMessageFields = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('human'), kind: z.literal('message'), ...plainPlanMessage }),
  z.discriminatedUnion('kind', [
    z.strictObject({ role: z.literal('thread'), kind: z.literal('message'), ...plainPlanMessage }),
    z.strictObject({ role: z.literal('thread'), kind: z.literal('notification'), ...plainPlanMessage })
  ]),
  z.discriminatedUnion('kind', [
    z.strictObject({ role: z.literal('pm'), kind: z.literal('message'), ...plainPlanMessage }),
    z.strictObject({ role: z.literal('pm'), kind: z.literal('error'), ...plainPlanMessage }),
    z.strictObject({ role: z.literal('pm'), kind: z.literal('confirmation'), ...plainPlanMessage }),
    z.strictObject({ role: z.literal('pm'), kind: z.literal('action_result'), ...plainPlanMessage }),
    z.strictObject({
      role: z.literal('pm'),
      kind: z.literal('question'),
      text: z.string().min(1),
      recommendation: z.string().nullable().default(null),
      options: z.array(z.string()).nullable().default(null)
    })
  ])
])
type PlanMessageFields = z.output<typeof planMessageFields>
export type NewPlanMessageFields = z.input<typeof planMessageFields>

export type PlanMessage = PlanMessageFields & {
  id: string
  sessionId: string
  senderSessionId?: string | null
  senderTitle?: string | null
  pendingAction?: import('@corral/core').PmAction | null
  planId: string | null
  runId: string | null
  createdAt: string
}
export type PlanQuestion = Extract<PlanMessageFields, { kind: 'question' }>

export interface Plan {
  id: string
  sessionId: string
  projectId: string
  parentId: string | null
  version: number
  title: string
  summary: string
  status: PlanStatus
  approvedAt: string | null
  // In the order the PM gave them; parentId above is the first
  deliveries: { key: string, id: string, title: string, reviewMode: ReviewMode, dependsOn?: { id: string, title: string }[] }[]
  tasks: {
    key: string
    change: PlanChange
    // True when the plan revises an existing task rather than adding a new
    // one; its edits are staged until approval
    revises: boolean
    taskId: string | null
    parentId: string | null
    ref: string | null
    title: string
    // Markdown, staged for a revised task: the short summary, and the
    // implementation plan ('' when none)
    description: string
    implementationPlan: string
    status: TaskStatus | null
    priority: TaskPriority
    humanReview: boolean
    dependsOn: string[]
  }[]
  createdAt: string
}

// A project's Drafts by the Plan session they belong to (GET
// /projects/:slug/drafts), newest session first
export interface DraftSession {
  sessionId: string
  title: string
  updatedAt: string
  // The status of the session's latest plan version
  planStatus: PlanStatus | null
  drafts: {
    taskId: string
    ref: string
    title: string
    type: TaskType
    priority: TaskPriority
  }[]
}

export interface PlanSessionDetail extends PlanSession {
  messages: PlanMessage[]
  plans: Plan[]
  // How many steps each ended turn took, by turn id (a message's runId).
  // Older turns that ran as Factory's runs aren't counted.
  turnSteps?: Record<string, number>
  // Leading system lines above each ended turn's first reply, keyed by runId.
  turnSetup?: Record<string, string[]>
}

// A client UUID makes a start safe to retry within the same project.
export const startPlanSessionInput = z.strictObject({
  id: z.uuid().optional(),
  projectId: z.uuid().nullable().default(null),
  // The PM's runtime for this session (D18); defaults to Juno's configured runtime when omitted
  runtime: agentRuntime.optional(),
  text: z.string().trim().default(''),
  model: z.string().nullable().optional(),
  // "Refine a task": a Backlog task ref attached to the message
  taskRef: z.string().trim().optional()
}).refine(input => input.text.length > 0 || input.taskRef, { message: 'Write a message or attach a task' })

// Strict: a human message is only text, so question fields are rejected
export const planMessageInput = z.strictObject({
  text: z.string().trim().default(''),
  taskRef: z.string().trim().optional()
}).refine(input => input.text.length > 0 || input.taskRef, { message: 'Write a message or attach a task' })

// Only the runtime locks once the session has messages (D18).
export const patchPlanSessionInput = z.strictObject({
  runtime: agentRuntime.optional(),
  model: z.string().nullable().optional()
}).refine(input => input.runtime !== undefined || input.model !== undefined)

// The plan's Drafts go to the board (Ready) or to the Backlog
export const approvePlanInput = z.object({
  to: z.enum(PLAN_APPROVAL_TARGETS).default('ready')
})

// Reins' agent (Juno, D36): its name, the runtime new conversations default
// to, and whether its turns are held back (a pause, or a usage limit, D3)
export interface ReinsAgent {
  id: string
  name: string
  runtime: AgentRuntime
  model: string | null
  paused: boolean
  pausedUntil: string | null
  // Turns waiting or running
  activeTurns: number
}

export const patchReinsAgentInput = z.strictObject({
  name: z.string().trim().min(1).max(40).optional(),
  runtime: agentRuntime.optional(),
  paused: z.boolean().optional()
})
export type PatchReinsAgentInput = z.input<typeof patchReinsAgentInput>

// The human's answer to a PM's confirm card
export const pmActionDecisionInput = z.object({
  decision: z.enum(['confirm', 'cancel'])
})
export type PmActionDecision = z.infer<typeof pmActionDecisionInput>['decision']
