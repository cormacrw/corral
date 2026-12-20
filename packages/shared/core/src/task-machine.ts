import { actorType, type Actor, type ActorType } from './actor.ts'
import { failedMergeGates, type MergeGate, type MergeGateFacts } from './merge-gates.ts'
import { checkDefinitionOfReady, type ReadyProblem, type TaskContent } from './ready.ts'
import { isRepeatedFeedback, REPEATED_FEEDBACK_REASON } from './review-feedback.ts'
import { isTaskDone, type CompletionState } from './completion.ts'
import { needsStatusReason, type ReasonStatus, type TaskStatus } from './status.ts'
import { deliversCode, requiresHumanReview, type TaskType } from './task.ts'

// The task state machine (D10). Every status change in Corral goes through
// `transition`; the server enforces it and rejects anything not listed here.

interface TaskStateFields {
  // D5: flagged tasks wait in Human review instead of auto-merging
  humanReview: boolean
  // D24: conflict repair retains the approved head through resubmission.
  rebaseOnly?: boolean
  approvedHeadSha?: string | null
  // Agent review rounds that ended in changes requested, since the task was
  // last unblocked
  reviewRounds: number
  // Failed runs since the task was last un-failed. Rate-limited, stopped and
  // interrupted runs don't count (D3, D10).
  failedRuns: number
  // Normalised state always identifies the deliverable. D19: a spike delivers
  // findings, not a PR, so human approval ends it without a merge.
  type: TaskType
}

// Reasons exist only while human intervention is needed. The normalizer is
// the boundary for flat database rows and checks the invariant at runtime.
export type TaskState = TaskStateFields & (
  | { status: ReasonStatus, reason: string }
  | { status: Exclude<TaskStatus, ReasonStatus>, reason: null }
)

export function normalizeTaskState(task: TaskStateFields & { status: TaskStatus, reason: string | null }): TaskState {
  if (needsStatusReason(task.status)) {
    const reason = task.reason?.trim()
    if (!reason) throw new Error('Blocked and failed tasks require a reason')
    return { ...task, status: task.status, reason }
  }
  return { ...task, status: task.status, reason: null }
}

interface TaskLimits {
  reviewRoundCap: number
  failedRunCap: number
}

// PRD §7.8 defaults
export const DEFAULT_LIMITS: Readonly<TaskLimits> = Object.freeze({ reviewRoundCap: 5, failedRunCap: 3 })

// Each event carries the facts its guard needs, so this module stays pure.
// The server gathers them from the database and GitHub.
export type TaskEvent =
  // Draft or Backlog → Ready: plan or task approved onto the board
  | { type: 'approve', content: TaskContent }
  // Draft → Backlog: the human keeps a proposed task for later or for refining
  | { type: 'accept' }
  // Ready → Backlog: sent back for rethinking
  | { type: 'send_back' }
  // Ready → In progress: the scheduler claims it
  | { type: 'claim', dependencies: readonly CompletionState[] }
  // In progress → Agent review: a pr_opened / pr_updated / pr_rebased / commit_submitted
  // outcome, a spike's findings_reported or a design's design_submitted
  | { type: 'submit', branchAtExpectedCommit: boolean, evidenceComplete: boolean }
  // Agent review → Ready, or Blocked once the review-round cap is
  // reached or when the feedback repeats the previous round's. `similarity`
  // compares it with the previous round's change request (feedbackSimilarity);
  // absent when there was none.
  | { type: 'changes_requested', similarity?: number | undefined }
  // Agent review → Human review for spikes, designs or flagged tasks,
  // otherwise Ready to merge
  | { type: 'review_approved' }
  // In progress or Agent review → Ready to merge: a rebase kept the earlier
  // approval, so the human isn't asked again (D24). Human review instead when
  // a criterion still needs a human check (D28).
  | { type: 'approval_carried', humanCheckOpen?: boolean | undefined }
  // Human review → Approved for designs, Merged for spikes, Ready to merge otherwise
  | { type: 'human_approve' }
  // A human adds a new human-only check after agent approval.
  | { type: 'require_human_check' }
  // Ready to merge → Ready: CI failed or the branch conflicts with the base
  | { type: 'ci_failed' }
  | { type: 'base_conflict', approvedHeadSha: string }
  // Ready to merge → Agent review: a new commit (not a base update) needs a fresh review
  | { type: 'head_moved' }
  // Ready to merge → Merged: Corral merged and GitHub confirmed it
  | { type: 'merged', gates: MergeGateFacts }
  // Ready to merge → Merged: a PR-free task, once the remote delivery branch was
  // read back and contains its integrated commit (D27)
  | { type: 'integrated', confirmedOnDeliveryBranch: boolean }
  // → Merged: GitHub shows the PR merged outside Corral. A fact, not a request.
  | { type: 'merged_outside' }
  // Human review, Ready to merge or Approved → Ready. A design keeps the
  // feedback on the version it sends back (D20).
  | { type: 'human_request_changes', feedback?: string | undefined }
  | { type: 'block', reason: string }
  | { type: 'fail', reason: string }
  // The author lost or released the lease without submitting.
  | { type: 'release' }
  // A failed run queues a retry or reaches the cap.
  | { type: 'run_failed' }
  // Blocked → Ready: the PM answered for the human (D30). It keeps the
  // counters, so an answer can't lift the review-round cap the way resolve does.
  | { type: 'answer' }
  // Blocked or Failed → Backlog or Ready
  | { type: 'resolve', to: ResolveTarget }
  // A no-progress stop is not a status: the task keeps it, or goes to Backlog.
  // The server only applies this to an idle stopped task (never a human API input).
  | { type: 'release_stop', to: 'backlog' | null }

export type TaskEventType = TaskEvent['type']

// Where the human can send a Blocked or Failed task
export const RESOLVE_TARGETS = ['backlog', 'ready'] as const satisfies readonly TaskStatus[]
export type ResolveTarget = typeof RESOLVE_TARGETS[number]

interface Rule {
  from: readonly TaskStatus[]
  actors: readonly ActorType[]
}

export const TRANSITION_RULES: Readonly<Record<TaskEventType, Rule>> = {
  approve: { from: ['draft', 'backlog'], actors: ['human'] },
  accept: { from: ['draft'], actors: ['human'] },
  send_back: { from: ['ready'], actors: ['human'] },
  claim: { from: ['ready'], actors: ['scheduler'] },
  submit: { from: ['in_progress'], actors: ['server'] },
  changes_requested: { from: ['agent_review'], actors: ['server'] },
  review_approved: { from: ['agent_review'], actors: ['server'] },
  approval_carried: { from: ['in_progress', 'agent_review'], actors: ['server'] },
  human_approve: { from: ['human_review'], actors: ['human'] },
  require_human_check: { from: ['ready_to_merge'], actors: ['server'] },
  ci_failed: { from: ['ready_to_merge'], actors: ['server'] },
  base_conflict: { from: ['ready_to_merge'], actors: ['server'] },
  head_moved: { from: ['ready_to_merge'], actors: ['server'] },
  merged: { from: ['ready_to_merge'], actors: ['server'] },
  integrated: { from: ['ready_to_merge'], actors: ['server'] },
  merged_outside: { from: ['agent_review', 'human_review', 'ready_to_merge'], actors: ['server'] },
  human_request_changes: { from: ['human_review', 'ready_to_merge', 'approved'], actors: ['human'] },
  block: { from: ['ready', 'in_progress', 'agent_review', 'human_review', 'ready_to_merge'], actors: ['server'] },
  fail: { from: ['in_progress', 'agent_review', 'ready_to_merge'], actors: ['server'] },
  release: { from: ['in_progress'], actors: ['server'] },
  // Ready also admits a failure replayed after lease reconciliation.
  run_failed: { from: ['ready', 'in_progress', 'agent_review'], actors: ['server'] },
  answer: { from: ['blocked'], actors: ['pm'] },
  resolve: { from: ['blocked', 'failed'], actors: ['human'] },
  release_stop: { from: ['ready', 'in_progress', 'agent_review'], actors: ['human'] }
}

export type TransitionError =
  | { code: 'invalid_transition', status: TaskStatus, event: TaskEventType }
  | { code: 'actor_not_allowed', actor: ActorType | null, event: TaskEventType }
  | { code: 'not_ready', problems: ReadyProblem[] }
  | { code: 'dependencies_not_merged' }
  | { code: 'invalid_outcome', problems: ('branch_not_at_expected_commit' | 'evidence_incomplete')[] }
  | { code: 'gates_failed', gates: MergeGate[] }
  | { code: 'integration_unconfirmed' }
  | { code: 'reason_required' }

export type TransitionResult =
  | { ok: true, task: TaskState }
  | { ok: false, error: TransitionError }

// The human's tasks start in Backlog. The PM's plan tasks start as Drafts,
// seen only in the plan until the human sends them to the board or the
// Backlog; its other tasks (documentation fixes) start in Backlog.
export function createTask(actor: Actor, humanReview: boolean, draft = false, taskType: TaskType = 'task'): TransitionResult {
  const type = actorType(actor)
  if (type !== 'human' && type !== 'pm') {
    return fail({ code: 'actor_not_allowed', actor: type, event: 'approve' })
  }
  return ok({ type: taskType, status: draft && type === 'pm' ? 'draft' : 'backlog', humanReview: requiresHumanReview(taskType, humanReview), reviewRounds: 0, failedRuns: 0, reason: null })
}

// D27/D29 integration feedback: Ready work that needs no plan approval
export function createFixTask(humanReview: boolean, taskType: TaskType = 'task'): TransitionResult {
  return ok({ type: taskType, status: 'ready', humanReview: requiresHumanReview(taskType, humanReview), reviewRounds: 0, failedRuns: 0, reason: null })
}

const CODE_ONLY_EVENTS: readonly TaskEventType[] = ['merged', 'integrated', 'merged_outside', 'ci_failed', 'base_conflict', 'head_moved', 'approval_carried']

function invalidForTaskType(task: Pick<TaskState, 'status' | 'type'>, event: TaskEventType): boolean {
  return (!deliversCode(task.type) && CODE_ONLY_EVENTS.includes(event)) || (task.status === 'approved' && task.type !== 'design')
}

export function transition(
  task: TaskState,
  event: TaskEvent,
  actor: Actor,
  limits: Readonly<TaskLimits> = DEFAULT_LIMITS
): TransitionResult {
  if (invalidForTaskType(task, event.type)) {
    return fail({ code: 'invalid_transition', status: task.status, event: event.type })
  }
  if (task.status === 'approved' && event.type === 'human_request_changes' && !event.feedback?.trim()) {
    return fail({ code: 'reason_required' })
  }
  const rule = TRANSITION_RULES[event.type]
  if (!rule.from.includes(task.status)) {
    return fail({ code: 'invalid_transition', status: task.status, event: event.type })
  }
  const type = actorType(actor)
  if (type === null || !rule.actors.includes(type)) {
    return fail({ code: 'actor_not_allowed', actor: type, event: event.type })
  }

  switch (event.type) {
    case 'approve': {
      const problems = checkDefinitionOfReady(event.content)
      if (problems.length > 0) return fail({ code: 'not_ready', problems })
      return ok({ ...task, status: 'ready' })
    }

    case 'send_back':
      return ok({ ...task, status: 'backlog', rebaseOnly: false, approvedHeadSha: null })

    case 'accept':
      return ok({ ...task, status: 'backlog' })

    case 'claim':
      // D10/D20: Ready tasks wait until every dependency finishes for its type
      if (event.dependencies.some(t => !isTaskDone(t))) {
        return fail({ code: 'dependencies_not_merged' })
      }
      return ok({ ...task, status: 'in_progress' })

    case 'submit': {
      const problems: ('branch_not_at_expected_commit' | 'evidence_incomplete')[] = []
      if (!event.branchAtExpectedCommit) problems.push('branch_not_at_expected_commit')
      if (!event.evidenceComplete) problems.push('evidence_incomplete')
      if (problems.length > 0) return fail({ code: 'invalid_outcome', problems })
      return ok({ ...task, status: 'agent_review' })
    }

    case 'changes_requested': {
      const reviewRounds = task.reviewRounds + 1
      task = task.rebaseOnly || task.approvedHeadSha ? { ...task, ...(task.rebaseOnly && { rebaseOnly: false }), ...(task.approvedHeadSha !== undefined && { approvedHeadSha: null }) } : task
      // Another round would go past the cap (flows.md step 7a)
      if (reviewRounds >= limits.reviewRoundCap) {
        return ok({ ...task, reviewRounds, status: 'blocked', reason: `Review-round cap reached (${limits.reviewRoundCap})` })
      }
      // Another round would likely end the same way, so a human looks first
      if (event.similarity !== undefined && isRepeatedFeedback(event.similarity)) {
        return ok({ ...task, reviewRounds, status: 'blocked', reason: REPEATED_FEEDBACK_REASON })
      }
      return ok({ ...task, reviewRounds, status: 'ready' })
    }

    case 'base_conflict':
      return ok({ ...task, status: 'ready', rebaseOnly: true, approvedHeadSha: event.approvedHeadSha })

    case 'ci_failed':
    case 'human_request_changes':
      return ok({
        ...task,
        ...(task.rebaseOnly && { rebaseOnly: false }),
        ...(task.approvedHeadSha !== undefined && { approvedHeadSha: null }),
        status: 'ready'
      })

    // D5: the task's flag sends it to a human, which the server also sets for
    // a human check (D28), and a design always goes
    // to one (D20). Spikes always go to a human to accept their findings (D19).
    case 'review_approved':
      return ok({ ...task, status: requiresHumanReview(task.type ?? 'task', task.humanReview) ? 'human_review' : 'ready_to_merge' })

    case 'approval_carried':
      return ok({ ...task, rebaseOnly: false, status: event.humanCheckOpen ? 'human_review' : 'ready_to_merge' })

    case 'require_human_check':
      return ok({ ...task, status: 'human_review' })

    case 'human_approve':
      // Only approveDesign sends this for a design, with the version it approves.
      return ok({ ...task, status: task.type === 'design' ? 'approved' : task.type === 'spike' ? 'merged' : 'ready_to_merge' })

    case 'head_moved':
      return ok({ ...task, status: 'agent_review' })

    case 'merged': {
      const gates = failedMergeGates(event.gates)
      if (gates.length > 0) return fail({ code: 'gates_failed', gates })
      return ok({ ...task, status: 'merged' })
    }

    case 'integrated':
      if (!event.confirmedOnDeliveryBranch) return fail({ code: 'integration_unconfirmed' })
      return ok({ ...task, status: 'merged' })

    case 'merged_outside':
      return ok({ ...task, status: 'merged', reason: null })

    case 'block':
    case 'fail': {
      const reason = event.reason.trim()
      if (!reason) return fail({ code: 'reason_required' })
      return ok({ ...task, status: event.type === 'block' ? 'blocked' : 'failed', reason })
    }

    case 'run_failed': {
      const failedRuns = task.failedRuns + 1
      if (failedRuns >= limits.failedRunCap) {
        return ok({ ...task, failedRuns, status: 'failed', reason: `Failed-run cap reached (${limits.failedRunCap})` })
      }
      return ok({ ...task, failedRuns, status: task.status === 'agent_review' ? 'agent_review' : 'ready' })
    }

    case 'release':
    case 'answer':
      return ok({ ...task, status: 'ready', reason: null })

    case 'resolve':
      // D10: resolving Failed resets the failed-run counter; resolving
      // Blocked resets the review-round counter. Sending back to Backlog
      // also drops any unfinished rebase-only round.
      return ok({
        ...task,
        status: event.to,
        reason: null,
        ...(event.to === 'backlog' && task.rebaseOnly && { rebaseOnly: false }),
        ...(event.to === 'backlog' && task.approvedHeadSha !== undefined && { approvedHeadSha: null }),
        failedRuns: task.status === 'failed' ? 0 : task.failedRuns,
        reviewRounds: task.status === 'blocked' ? 0 : task.reviewRounds
      })

    case 'release_stop':
      // The failed-run counter stays: only resolving Failed resets it (D10)
      return ok({
        ...task,
        status: event.to ?? (task.status === 'agent_review' ? 'agent_review' : 'ready'),
        ...(event.to === 'backlog' && { rebaseOnly: false, approvedHeadSha: null })
      })
  }
}

// The events this actor may attempt on this task right now. Guards can still
// reject them; this is for showing or hiding actions in the UI.
export function availableEvents(task: Pick<TaskState, 'status' | 'type'>, actor: Actor): TaskEventType[] {
  const type = actorType(actor)
  if (type === null) return []
  return (Object.keys(TRANSITION_RULES) as TaskEventType[]).filter((event) => {
    const rule = TRANSITION_RULES[event]
    if (event === 'human_approve' && task.type === 'design') return false
    if (event === 'release_stop') return false // Offered by the Inbox item, not the status menu
    if (invalidForTaskType(task, event)) return false
    return rule.from.includes(task.status) && rule.actors.includes(type)
  })
}

function ok(task: TaskStateFields & { status: TaskStatus, reason: string | null }): TransitionResult {
  return { ok: true, task: normalizeTaskState(task) }
}

function fail(error: TransitionError): TransitionResult {
  return { ok: false, error }
}
