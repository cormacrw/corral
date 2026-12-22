import { EVIDENCE_KINDS, RESOLVE_TARGETS, REVIEW_VERDICTS, richTextIssue, TASK_PRIORITIES, TASK_TYPES, type Actor, type AgentRole, type CriterionVerdict, type GateCheck, type ReworkReason, type ReviewMode, type EvidenceKind, type ParentStage, type ReasonStatus, type ReviewVerdict, type TaskKind, type TaskPriority, type TaskStatus, type TaskType } from '@corral/core'
import { z } from 'zod'

// Structural safety only; semantic Ready checks belong in core.
const richTextDocument = z.looseObject({ type: z.literal('doc') }).superRefine((doc, ctx) => {
  const issue = richTextIssue(doc)
  if (issue) ctx.addIssue({ code: 'custom', ...issue })
})

export const createTaskInput = z.object({
  title: z.string().trim().min(1),
  description: richTextDocument.nullable().default(null),
  // How to build it, for agents; the description stays a short human summary
  implementationPlan: richTextDocument.nullable().default(null),
  type: z.enum(TASK_TYPES),
  priority: z.enum(TASK_PRIORITIES).default('medium'),
  parentId: z.uuid().nullable().default(null),
  // Defaults to the project's setting (D5)
  humanReview: z.boolean().optional(),
  acceptanceCriteria: z.array(z.union([z.string().trim().min(1), z.object({ text: z.string().trim().min(1), checkedByHuman: z.boolean().optional() })])).default([]),
  // Task numbers in the same project
  dependsOn: z.array(z.number().int().positive()).default([])
})
export type CreateTaskInput = z.input<typeof createTaskInput>

// design/task.md: a PATCH per field, saved as you go
export const patchTaskInput = z.object({
  title: z.string().trim().min(1).optional(),
  description: richTextDocument.nullable().optional(),
  implementationPlan: richTextDocument.nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  type: z.enum(TASK_TYPES).optional(),
  parentId: z.uuid().nullable().optional(),
  humanReview: z.boolean().optional(),
  // Replaces the list; existing criteria keep their IDs when their text is unchanged
  acceptanceCriteria: z.array(z.object({ id: z.uuid().optional(), text: z.string().trim().min(1), checkedByHuman: z.boolean().optional() }))
    .refine(criteria => new Set(criteria.flatMap(c => c.id ? [c.id] : [])).size === criteria.filter(c => c.id).length, 'Each criterion id can appear only once')
    .optional(),
  // Task numbers in the same project; replaces the list
  dependsOn: z.array(z.number().int().positive()).optional()
})
export type PatchTaskInput = z.infer<typeof patchTaskInput>

// DELETE /projects/:slug/tasks/:number, whose body is optional
export const deleteTaskInput = z.object({
  reason: z.string().optional()
})

export const addCommentInput = z.object({
  body: z.string().trim().min(1),
  pinned: z.boolean().default(false)
})

export interface Comment {
  id: string
  taskId: string
  author: Actor
  body: string
  pinned: boolean
  createdAt: string
}
export interface AuditEntry {
  id: number
  projectId: string | null
  taskId: string | null
  actor: Actor
  // The acting agent's name, or the PM's for an action the human confirmed
  // through it; null for the human and Corral, or when the agent is gone
  agentName: string | null
  action: string
  detail: Record<string, unknown>
  createdAt: string
}

export const taskListQuery = z.object({
  // Board shows everything but Backlog; the Backlog view shows only Backlog (D10)
  view: z.enum(['board', 'backlog', 'all']).default('all')
})

// The transitions a human can ask for over HTTP (D10). Everything else is
// triggered by the server or scheduler.
export const humanTransitionInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('approve') }),
  z.object({ type: z.literal('accept') }),
  z.object({ type: z.literal('send_back') }),
  z.object({ type: z.literal('human_request_changes'), feedback: z.string().trim().min(1).optional() }),
  z.object({ type: z.literal('resolve'), to: z.enum(RESOLVE_TARGETS) })
])
export type HumanTransitionInput = z.infer<typeof humanTransitionInput>

export interface Lease {
  agentId: string
  runId: string
  role: AgentRole
  expiresAt: string
}

export interface TaskAgent {
  id: string
  name: string
}

export interface TaskCommit {
  sha: string
  url: string
}

// The latest PR-free submission of a delivery task (D27), which has no task PR.
// Agent-approved and integrated are separate commits: integration can rewrite it.
export interface TaskSubmissionSummary {
  sequence: number
  targetBranch: string
  submitted: TaskCommit
  approved: TaskCommit | null
  integrated: TaskCommit | null
  integratedAt: string | null
}

// A parent's sub-tasks and delivery, computed on read (D31). `total` counts
// every live sub-task; `planned` says whether any has left Backlog, and
// `drafting` whether they're all still Drafts in a plan.
export interface ParentRollup {
  parentId: string
  stage: ParentStage
  reviewMode: ReviewMode
  done: number
  total: number
  planned: boolean
  drafting: boolean
}

interface TaskFields {
  id: string
  projectId: string
  // PREFIX-NUMBER, e.g. COR-29 (D13)
  ref: string
  number: number
  title: string
  description: unknown
  // Rich text, or null when the task has none
  implementationPlan: unknown
  priority: TaskPriority
  type: TaskType
  kind: TaskKind
  parentId: string | null
  // The parent of a sub-task, and the rollup of a parent (D31). A task in a
  // collapsed one-task delivery has neither: it's top-level.
  parentTask: { id: string, ref: string, title: string } | null
  rollup: ParentRollup | null
  humanReview: boolean
  started?: boolean
  reworkReason?: ReworkReason | null
  reviewRounds: number
  failedRuns: number
  paused: boolean
  branch: string | null
  pr: { number: number, url: string } | null
  // `met` comes from the latest review of the current commit (design/task.md)
  // `confirmedByHuman`: a human check that a person's approval confirmed, so it's
  // met. Agents never give these a verdict (D28).
  acceptanceCriteria: { id: string, position: number, text: string, checkedByHuman?: boolean, confirmedByHuman?: boolean, met: boolean | null }[]
  // Refs of the tasks this one waits on
  dependsOn: string[]
  // Unfinished prerequisite deliveries, and unfinished deliveries of Merged dependencies
  // in another delivery, with titles for display and IDs for links.
  waitingOnDeliveries: { id: string, title: string }[]
  lease: Lease | null
  // The agents of the task's latest authoring (designer for design tasks) and reviewer runs. Tasks aren't
  // assigned ahead of time: a free agent claims them (D15), so these are null
  // until a run of that role exists.
  developer: TaskAgent | null
  reviewer: TaskAgent | null
  // The commit last submitted for review
  headSha: string | null
  latestReview: Review | null
  mergeCommitSha: string | null
  mergedAt: string | null
  submission: TaskSubmissionSummary | null
  // Required checks seen passing when the task reached Human review
  gateChecks: GateCheck[] | null
  // The approved design version a build task builds, and the screens it
  // covers (D20)
  design: TaskDesignPin | null
  createdAt: string
  updatedAt: string
}

// Draft ownership follows the latest proposed plan that includes the task.
// Draft ownership and status reasons cannot leak into unrelated statuses.
export type Task = TaskFields & (
  | { status: 'draft', statusReason: null, draftSession: { id: string, title: string } | null }
  | { status: ReasonStatus, statusReason: string, draftSession: null }
  | { status: Exclude<TaskStatus, 'draft' | ReasonStatus>, statusReason: null, draftSession: null }
)

export type TaskDesignPin = {
  // The design task, e.g. COR-70
  taskRef: string
  version: number
  screens: string[]
  // A newer approved version of the design, when the task hasn't started:
  // the pin is stale and shows "design changed: v1 → v2" until it's
  // repinned or revised (D20). Null otherwise.
  newerVersion: number | null
} | {
  // A Design session's sent component version (D41), linked at
  // /design/sessions/<sessionId>
  taskRef: null
  sessionId: string
  sessionTitle: string
  version: number
  components: { componentId: string, title: string, storyIds: string[] }[]
  // A newer version sent from the same session, when the task hasn't started
  newerVersion: number | null
}
interface EvidenceBase {
  // Task evidence endpoint only. A resolve can move Inbox since independently.
  changesRequestedAt?: string
  id: string
  taskId: string | null
  criterionId: string | null
  runId: string
  round: number
  note: string
  createdAt: string
}

// Notes have no file. All D21 artifact kinds retain complete file metadata.
export type Evidence = EvidenceBase & (
  | { kind: 'note', fileName: null, contentType: null, size: 0, url: null }
  | { kind: Exclude<EvidenceKind, 'note'>, fileName: string, contentType: string, size: number, url: string }
)

const evidenceInputBase = {
  criterionId: z.string().uuid().nullable().default(null)
}
export const evidenceInputSchema = z.discriminatedUnion('kind', [
  z.object({
    ...evidenceInputBase,
    kind: z.literal('note'),
    note: z.string({ error: 'A note needs its text: explain how the criterion is met' }).trim().min(1, 'A note needs its text: explain how the criterion is met')
  }).strict(),
  z.object({
    ...evidenceInputBase,
    kind: z.enum(EVIDENCE_KINDS).exclude(['note']),
    note: z.string().default(''),
    fileName: z.string({ error: 'A file needs its fileName' }).trim().min(1, 'A file needs its fileName'),
    contentType: z.string({ error: 'A file needs its contentType' }).trim().min(1, 'A file needs its contentType'),
    dataBase64: z.string({ error: 'Pass the path of the file to attach, or use kind "note" to explain a criterion with nothing to show' })
  }).strict()
])

export const reviewVerdict = z.enum(REVIEW_VERDICTS)

export interface Review {
  id: string
  taskId: string
  runId: string
  round: number
  headSha: string
  verdict: ReviewVerdict
  summary: string
  criteria: CriterionVerdict[]
  author: Actor
  createdAt: string
}
