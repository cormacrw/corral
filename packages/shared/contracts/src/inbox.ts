import { RESOLVE_TARGETS, type AgentRole, type InboxAction, type AgentRuntime, type DeliveryFixKind, type DeliveryRebaseDecision, type DeliveryReviewFinding, type ReviewMode, type DeliveryReviewState, type TaskKind } from '@corral/core'
import { z } from 'zod'
import type { Deployment } from './deployments.ts'
import type { Plan, PlanQuestion } from './plans.ts'
import type { PullRequestDetail, PullRequestFile, PullRequestStatus } from './pull-requests.ts'
import type { Evidence, Task, TaskCommit } from './tasks.ts'

// ── Inbox (D11, design/inbox.md) ───────────────────────────────────────────

const TASK_INBOX_ITEM_TYPES = ['human_review', 'question', 'blocked', 'failed', 'stopped', 'activity'] as const
export type TaskInboxItemType = typeof TASK_INBOX_ITEM_TYPES[number]
const INBOX_ITEM_TYPES = [...TASK_INBOX_ITEM_TYPES, 'plan_thread', 'delivery_review', 'pm_message', 'release_notes', 'delivery_conflict', 'runner_update', 'delivery_activity'] as const

interface InboxItemBase {
  project: { id: string, slug: string, name: string, thumbnailColor: string | null, thumbnailUrl: string | null }
  subject: string
  preview: string
  // Short stored prose for task and delivery items needing the human.
  message?: string
  sender: { name: string, role: AgentRole | 'system' }
  at: string
  // Not opened since it arrived (`at`). Plan threads follow their session's
  // flag. PM messages and release notes store their own read timestamps.
  // Resolved items are always read.
  unread: boolean
}

// A developer's one-line work note, posted as a task comment. taskRef names
// the task on a delivery item, where the notes come from several tasks.
export interface InboxNote {
  text: string
  taskRef: string | null
  at: string
}

// What happened after the human last acted on an item
export interface InboxSince {
  // Their latest request for changes or answer
  at: string
  // What they said; null when they resolved the task without a word
  text: string | null
  notes: InboxNote[]
  // Always empty on a task item
  fixTasks: { id: string, ref: string, title: string }[]
}

// A file or link added since then. The kind is the evidence's, or `design`
// for a design version, whose url is its preview. Written notes have no file
// and are never listed.
export interface InboxArtifact {
  id: string
  kind: Exclude<Evidence['kind'], 'note'> | 'design'
  name: string
  url: string
  // The task it came from, on a delivery item
  taskRef: string | null
  at: string
}

interface ReviewChanges {
  // Null when the human has never acted on the item
  since: InboxSince | null
  // Everything, when since is null
  newArtifacts: InboxArtifact[]
}

// An item raised by a developer or reviewer run, about a task. Needs-you
// items carry the review changes; Activity and Resolved ones don't.
export interface TaskInboxItem extends InboxItemBase, Partial<ReviewChanges> {
  parentId?: undefined
  body: string
  // The task ID for Needs-you items; the audit entry for Activity and Resolved
  id: string
  type: TaskInboxItemType
  taskId: string
  taskRef: string
  prUrl: string | null
  // Set on Resolved items: what the human did
  resolution: string | null
}

// Something the PM did that isn't about one task, such as changing a project's
// settings. Its body links to the PM conversation that did it.
export interface PmActivityItem extends InboxItemBase {
  id: string
  type: 'activity'
  parentId?: undefined
  body: string
  taskId: null
  taskRef: null
  prUrl: null
  resolution: null
}

// Read-only history of a delivery PR, independent of the delivery's tasks.
export interface DeliveryActivityItem extends InboxItemBase {
  id: string
  type: 'delivery_activity'
  parentId: string
  // Keep the stored event name, including events added by newer servers.
  event: string
  taskId: null
  taskRef: null
  prUrl: string | null
  body: string
  resolution: string | null
}

// An open Plan session waiting on a human decision (D11): a question, a plan
// needing approval or a failed PM turn. Unread replies stay in Plan.
interface PlanThreadBase extends Omit<InboxItemBase, 'project'> {
  project: InboxItemBase['project'] | null
  // The session ID
  id: string
  type: 'plan_thread'
  // Not about a task, so these are always null
  taskId: null
  taskRef: null
  prUrl: null
  resolution: null
  sessionId: string
  runtime: AgentRuntime
  // Set while a PM turn is running
  activeRunId: string | null
}

type PlanThreadPlan = Pick<Plan, 'id' | 'version' | 'title' | 'summary'> & { deliveryCount: number, taskCount: number }

// What the thread waits on: its status always comes with what that status
// needs. 'failed' carries the error the PM's last turn ended with.
export type PlanThreadAttention =
  | { status: 'question', question: Pick<PlanQuestion, 'text' | 'recommendation' | 'options'>, plan: null, planId: null, failure: null }
  | { status: 'needs_approval', question: null, plan: PlanThreadPlan, planId: string, failure: null }
  | { status: 'failed', question: null, plan: null, planId: null, failure: string }

export type PlanThreadItem = PlanThreadBase & PlanThreadAttention

export const deliveryReviewActionInput = z.object({
  // `rebase` sends a delivery PR conflict round the automatic rebase again.
  // `decide` answers a delivery fix's question, by alternative or in writing.
  action: z.enum(['approve', 'request_changes', 'rebase', 'decide']),
  headSha: z.string().min(1),
  text: z.string().trim().optional(),
  alternative: z.number().int().min(0).optional(),
  // What the human confirmed on this approval (D27, D28). The server compares
  // these with what the delivery's tasks need now, not with what the client saw.
  confirmedCriteria: z.array(z.uuid()).default([]),
  confirmedTasks: z.array(z.uuid()).default([])
}).refine(input => input.action !== 'request_changes' || Boolean(input.text), { message: 'Describe the changes needed', path: ['text'] })
  .refine(input => input.action !== 'decide' || input.alternative !== undefined || Boolean(input.text), { message: 'Pick an alternative or write an answer', path: ['text'] })
export type DeliveryReviewActionInput = z.input<typeof deliveryReviewActionInput>

export interface DeliveryReviewRound {
  round: number
  verdict: 'approved' | 'changes_requested'
  reviewer: { id: string, name: string }
  headSha: string
  summary: string
  findings: DeliveryReviewFinding[]
  at: string
}

export interface DeliveryReviewItem extends InboxItemBase, ReviewChanges {
  id: string
  type: 'delivery_review'
  parentId: string
  taskId: null
  taskRef: null
  prUrl: string
  body: string
  resolution: null
  headSha: string
  reviewRounds: DeliveryReviewRound[]
  findings: DeliveryReviewFinding[]
  tasks: DeliveryReviewTask[]
}

// A task on the delivery review. `humanReview` and `humanChecks` (criterion IDs)
// are what the human must confirm to approve the delivery. PR-free tasks skip
// task-level human review, so they carry them; task-PR tasks had it already.
export interface DeliveryReviewTask {
  task: Task
  evidence: Evidence[]
  humanReview: boolean
  humanChecks: string[]
}

// One board task on a delivery's review. Exactly one of its PR and integrated
// commit is set once its work reached the delivery branch. `humanChecks` are
// criterion IDs, with their text in `criteria`.
export interface DeliveryReviewTaskRow extends Omit<DeliveryReviewTask, 'task'> {
  id: string
  ref: string
  title: string
  kind: TaskKind
  merged: boolean
  prNumber: number | null
  prUrl: string | null
  integratedCommit: TaskCommit | null
  // Who passed it: `human` when it had its own human review, which is what
  // the review's You saw counts. Null until someone has.
  reviewedBy: 'human' | 'reviewer' | null
  criteria: Task['acceptanceCriteria']
  criteriaMet: number
  criteriaTotal: number
}

// The human's last request for changes, and what moved since that head.
// `files` is capped as `PullRequestDetail.files` is; the rest is at `diffUrl`.
// A diff GitHub can't give leaves `files` empty and `truncated` true. After a
// rebase a file's patch is its whole change on the delivery, not the change since.
export interface DeliveryReviewFeedback {
  text: string
  at: string
  headSha: string | null
  // A snapshot from the request, so renaming or removing a task keeps the link
  fixTasks: InboxSince['fixTasks']
  files: PullRequestFile[]
  totalFiles: number
  truncated: boolean
  diffUrl: string | null
}

// GET /deliveries/:id/review. Actions go to POST on the same path, with `headSha`.
export interface DeliveryReview {
  parentId: string
  title: string
  goal: string
  reviewMode: ReviewMode
  state: DeliveryReviewState | null
  targetBranch: string
  headSha: string | null
  // Null until the delivery has a PR
  pr: PullRequestDetail | null
  gateChecks: PullRequestStatus['ci']['checks']
  // Commits on the target branch that the delivery branch doesn't have; null if
  // GitHub couldn't say
  targetMovedBy: number | null
  // Newest first
  rounds: DeliveryReviewRound[]
  tasks: DeliveryReviewTaskRow[]
  // How many of `tasks` had their own human review
  seenByHuman: number
  lastFeedback: DeliveryReviewFeedback | null
  // The unfinished task resolving a rebase conflict, from before fixes ran with no task
  // A rebase conflict is waiting for the final checkpoint (D27)
  conflictPending: boolean
  mergeCommitSha: string | null
}

export interface PmMessageItem extends Omit<InboxItemBase, 'project'> {
  id: string
  type: 'pm_message'
  project: InboxItemBase['project'] | null
  sessionId: string | null
  body: string
  taskId: null
  taskRef: null
  prUrl: null
  resolution: string | null
}

export interface ReleaseNotesItem extends InboxItemBase {
  id: string
  type: 'release_notes'
  parentId?: never
  deploymentId: string
  fromSha: string | null
  toSha: string
  notes: string | null
  notesStatus: Deployment['notesStatus']
  taskId: null
  taskRef: null
  prUrl: null
  resolution: string | null
}

// A delivery PR that couldn't rebase onto the target branch (D27)
export interface DeliveryConflictItem extends InboxItemBase, ReviewChanges {
  // A delivery fix's question for the human (D29), which this item then is
  decision?: DeliveryRebaseDecision
  // Recovery ran out (D11, D29): why it stopped, until Retry or the merge
  stopped?: { error: string, fix: DeliveryFixKind | null }
  id: string
  type: 'delivery_conflict'
  parentId: string
  taskId: null
  taskRef: null
  prUrl: string
  body: string
  resolution: null
  headSha: string
  targetBranch: string
}

// A runner that can't update (COR-435). It belongs to no project: runners serve
// them all, and it clears itself once the runner reports the server's build.
export interface RunnerUpdateItem extends Omit<InboxItemBase, 'project'> {
  id: string
  type: 'runner_update'
  project: null
  runnerId: string
  online: boolean
  commit: string
  serverCommit: string
  body: string
  taskId: null
  taskRef: null
  prUrl: null
  resolution: null
}

export type InboxItem = PmMessageItem | TaskInboxItem | PmActivityItem | PlanThreadItem | DeliveryReviewItem | ReleaseNotesItem | DeliveryConflictItem | RunnerUpdateItem | DeliveryActivityItem

// Decisions and undismissed PM messages (D11). Everything here counts.
export type ActionableInboxItem = Exclude<InboxItem, ReleaseNotesItem | PmActivityItem | DeliveryActivityItem>

export interface Inbox {
  // Newest first by when each began waiting
  needsYou: ActionableInboxItem[]
  // Informational, newest first: what agents and the PM did, and release notes
  // until they're dismissed
  activity: (TaskInboxItem | PmActivityItem | DeliveryActivityItem | ReleaseNotesItem)[]
  resolved: (PmMessageItem | TaskInboxItem | DeliveryActivityItem | ReleaseNotesItem)[]
  // needsYou's length; every Inbox badge is this or its per-project share
  count: number
}

// POST /inbox/read: the human opened an item. Plan threads, PM messages and release notes
// have their own read routes.
export const inboxReadInput = z.object({
  type: z.enum(INBOX_ITEM_TYPES).exclude(['plan_thread', 'pm_message', 'release_notes']),
  id: z.string().min(1)
})
export type InboxReadInput = z.infer<typeof inboxReadInput>

// What the human can do from an item's tray (design/inbox.md, D10)
export const inboxActionInput = z.discriminatedUnion('action', [
  // Blocked: answer the question or clarify, and continue In progress
  z.object({ action: z.literal('clarify'), text: z.string().trim().min(1) }),
  z.object({ action: z.literal('send_back') }),
  // Failed or Blocked: resolve to a status (D10). Also releases a no-progress stop
  z.object({ action: z.literal('resolve'), to: z.enum(RESOLVE_TARGETS), text: z.string().trim().optional() }),
  // Stopped without progress: try again from the status it stopped in
  z.object({ action: z.literal('retry'), text: z.string().trim().optional() }),
  // Human review
  z.object({ action: z.literal('approve'), text: z.string().trim().optional() }),
  z.object({ action: z.literal('request_changes'), text: z.string().trim().min(1) }),
  z.object({ action: z.literal('delete'), text: z.string().trim().optional() })
])
export type InboxActionInput = z.infer<typeof inboxActionInput>
// Every Inbox action has an input shape here
true satisfies (InboxAction extends InboxActionInput['action'] ? true : false)
