import {
  AGENT_ROLES,
  DEPLOYMENT_NOTES_STATUSES,
  DESIGN_VERSION_STATUSES,
  EVIDENCE_KINDS,
  REVIEW_MODES,
  DELIVERY_REVIEW_STATES,
  MERGE_METHODS,
  PLAN_CHANGES,
  PLAN_STATUSES,
  REVIEW_VERDICTS,
  RUN_OUTCOMES,
  RUN_STATES,
  TASK_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES
} from '@corral/core'
import { factory } from './schemas.ts'

// Columns call these while their table is being defined, so every enum lives
// here, outside the import cycles between the table modules
export const taskStatus = factory.enum('task_status', TASK_STATUSES)
export const taskPriority = factory.enum('task_priority', TASK_PRIORITIES)
export const taskType = factory.enum('task_type', TASK_TYPES)
export const taskKind = factory.enum('task_kind', TASK_KINDS)
export const agentRole = factory.enum('agent_role', AGENT_ROLES)
export const runState = factory.enum('run_state', RUN_STATES)
export const runOutcome = factory.enum('run_outcome', RUN_OUTCOMES)
export const mergeMethod = factory.enum('merge_method', MERGE_METHODS)
export const taskReviewMode = factory.enum('review_mode', REVIEW_MODES)
export const deliveryReviewState = factory.enum('delivery_review_state', DELIVERY_REVIEW_STATES)
export const planStatus = factory.enum('plan_status', PLAN_STATUSES)
export const planChange = factory.enum('plan_change', PLAN_CHANGES)
export const reviewVerdict = factory.enum('review_verdict', REVIEW_VERDICTS)
export const evidenceKind = factory.enum('evidence_kind', EVIDENCE_KINDS)
export const designVersionStatus = factory.enum('design_version_status', DESIGN_VERSION_STATUSES)
export const deploymentNotesStatus = factory.enum('deployment_notes_status', DEPLOYMENT_NOTES_STATUSES)
