import { REVIEW_MODE_CHOICES, type DeliveryFixKind, type ReviewMode, type DeliveryReviewState } from '@corral/core'
import { z } from 'zod'
import type { Task } from './tasks.ts'

// Corral keeping the delivery branch on top of its target branch (D27). Only
// `failed` needs anyone: it's an operational stop that a retry clears.
// `conflict_pending` is progress: resolved once, when the delivery is about to land.
export type DeliverySync =
  | { state: 'rebasing' }
  | { state: 'conflict_pending', files: string[] }
  | { state: 'fixing', fix: DeliveryFixKind, reason: string, files: string[], developer: DeliveryFixDeveloper | null, attempts: number }
  | { state: 'deciding', question: string }
  | { state: 'failed', error: string, fix?: DeliveryFixKind | null }

// A developer run on a delivery, with no task (D29)
export interface DeliveryFixDeveloper {
  agentId: string
  name: string
  runId: string
  runNumber: number
}

// A developer run on the delivery that has ended: `behaviourChanged` is null when
// it never reported, and `reReviewed` when no review was at stake
export interface DeliveryFixRun {
  runId: string
  runNumber: number
  fix: DeliveryFixKind
  developer: string
  reason: string
  state: string
  outcome: string | null
  summary: string | null
  behaviourChanged: boolean | null
  reReviewed: boolean | null
  at: string
}

// One line of a delivery's own history: what happened, by whom, on which commits
export interface DeliveryHistoryEntry {
  id: string
  at: string
  actor: string
  event: string
  text: string
  detail: Record<string, unknown>
}

// A group of tasks, usually one approved plan. The description is markdown.
export interface Delivery {
  id: string
  // Its parent task (D31); null for a collapsed one-task delivery
  taskId: string | null
  taskRef: string | null
  // When its PR merged, or for a direct parent when its last sub-task landed
  mergedAt: string | null
  projectId: string
  title: string
  description: string
  dependsOn: string[]
  blocks: string[]
  reviewMode: ReviewMode
  // The delivery branch and its PR into the target branch (D27); null until
  // Corral creates them, and always in `direct` mode
  branch: string | null
  prNumber: number | null
  prUrl: string | null
  prHeadSha: string | null
  // The commit the current approval was given on, and the target commit its
  // head now sits on (COR-291)
  approvedHeadSha: string | null
  approvedBaseSha: string | null
  reviewState: DeliveryReviewState | null
  sync: DeliverySync | null
  // True once a task has opened a PR or merged: its work already went to the
  // mode's branch, so the review mode can't change any more
  reviewModeLocked: boolean
  // Tasks outside Draft and Backlog, and how many of them are merged
  taskCount: number
  mergedCount: number
  createdAt: string
  updatedAt: string
}

// The delivery with every task in it, Drafts included, for the dependency canvas
export interface DeliveryDetail extends Delivery {
  tasks: Task[]
  // Newest first
  fixes: DeliveryFixRun[]
}

export const setDeliveryDependenciesInput = z.object({ dependsOn: z.array(z.uuid()) })

export const patchDeliveryInput = z.object({
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  reviewMode: z.enum(REVIEW_MODE_CHOICES).optional()
})
export type PatchDeliveryInput = z.infer<typeof patchDeliveryInput>
