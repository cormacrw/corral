import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn
} from 'drizzle-orm/pg-core'
import { CODE_TASK_TYPES, REASON_STATUSES, type GateCheck, type ReworkReason, type RetryStop } from '@corral/core'
import { actor, createdAt, sqlList, updatedAt } from './columns.ts'
import { agentRole, deliveryReviewState, taskKind, taskPriority, taskReviewMode, taskStatus, taskType } from './enums.ts'
import { projects } from './projects.ts'
// Import cycle with runs.ts: tasks.leaseRunId and runs.taskId point at each
// other. See schema.ts.
import { runs } from './runs.ts'
import { factory } from './schemas.ts'

// A reviewed unit of work, or a parent task whose subtasks are the work (D31).
// Status, counters and reason mirror core's TaskState; leases are the lock.
// A parent's own row carries its delivery: the branch its subtasks land on,
// that branch's PR into the target branch, and where the PR is in review.
export const tasks = factory.table('tasks', {
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid().notNull().references(() => projects.id, { onDelete: 'cascade' }),
  // Per-project number; the ref is `${project.prefix}-${number}` (D13). Null
  // only on an unlisted parent: the delivery of one subtask, which people see
  // as that task alone, until a second subtask gives it a number
  number: integer(),
  // The parent task a subtask belongs to (D31)
  parentId: uuid(),
  title: text().notNull(),
  // Rich-text document from the editor (design/task.md)
  description: jsonb(),
  // Implementation detail for agents (approach, files, edge cases); the
  // description above is the short summary people read. Null when none.
  implementationPlan: jsonb(),
  status: taskStatus().notNull().default('backlog'),
  priority: taskPriority().notNull().default('medium'),
  type: taskType().notNull(),
  kind: taskKind().notNull().default('normal'),
  humanReview: boolean().notNull().default(false),
  reworkReason: text().$type<ReworkReason>(),
  rebaseOnly: boolean().notNull().default(false),
  approvedHeadSha: text(),
  // The failed checks that started this developer round, until it submits (D29)
  ciFix: jsonb().$type<GateCheck[]>(),
  reviewRounds: integer().notNull().default(0),
  failedRuns: integer().notNull().default(0),
  // Durable stop episode, its one PM triage session, and explicit retry choices.
  retryStop: jsonb().$type<RetryStop>(),
  // Why the task is Blocked or Failed (D10, D11)
  statusReason: text(),
  // Set when the human stops a run, so the scheduler doesn't restart it (flows.md §3)
  paused: boolean().notNull().default(false),
  branch: text(),
  // 0: existing PR/spike/design path. Positive: negotiated PR-free protocol.
  // Additive rollout: never infer this from a nullable PR number on old rows.
  integrationProtocol: integer().notNull().default(0),
  prNumber: integer(),
  prUrl: text(),
  // The commit the developer last submitted; reviews and approvals are tied to it
  headSha: text(),
  // Set after asking GitHub to merge the base branch in, so the next head
  // keeps its approval (R7: a clean mechanical update keeps approval)
  branchUpdateRequested: boolean().notNull().default(false),
  // Required checks seen passing when the task reached Human review (design/inbox.md)
  gateChecks: jsonb().$type<GateCheck[]>(),
  // Recorded when GitHub confirmed the merge (PRD §7.9)
  mergeCommitSha: text(),
  mergedAt: timestamp({ withTimezone: true }),

  // A parent's delivery (D27), set on parents only. The review mode, from the
  // plan or the project's default when the parent was created. The branch and
  // its PR into the target branch, null until Corral creates them. The commit
  // the current approval was given on, agent's or human's, and the target
  // commit its head now sits on: a validated rebase moves deliveryPrHeadSha and
  // the base and leaves the commit, anything else clears both (COR-291). Why
  // synchronizing with the target branch stopped, until a human retries; a
  // retry counts failures afresh from deliverySyncRetriedAt. The merge GitHub
  // confirmed. deliveryUpdatedAt moves with any of these, not with the task.
  deliveryReviewMode: taskReviewMode(),
  deliveryBranch: text(),
  deliveryPrNumber: integer(),
  deliveryPrHeadSha: text(),
  deliveryApprovedHeadSha: text(),
  deliveryApprovedBaseSha: text(),
  deliveryReviewState: deliveryReviewState(),
  deliverySyncError: text(),
  deliverySyncRetriedAt: timestamp({ withTimezone: true }),
  deliveryMergeCommitSha: text(),
  deliveryMergedAt: timestamp({ withTimezone: true }),
  deliveryUpdatedAt: timestamp({ withTimezone: true }),

  // Fencing token: goes up by one on every claim and never goes down, so a
  // stale runner's writes can be rejected (stale-runners-and-fencing.md)
  leaseEpoch: integer().notNull().default(0),
  leaseRunId: uuid().references((): AnyPgColumn => runs.id, { onDelete: 'set null' }),
  leaseRole: agentRole(),
  leaseAcquiredAt: timestamp({ withTimezone: true }),
  leaseHeartbeatAt: timestamp({ withTimezone: true }),
  leaseExpiresAt: timestamp({ withTimezone: true }),

  createdBy: actor('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  // Soft delete (D10); Backlog tasks are deleted outright instead
  deletedAt: timestamp({ withTimezone: true })
}, t => [
  unique('tasks_project_number_unique').on(t.projectId, t.number),
  unique('tasks_project_id_unique').on(t.projectId, t.id),
  // Migration uses SET NULL (parent_id) to preserve the required project.
  foreignKey({ name: 'tasks_parent_same_project_fk', columns: [t.projectId, t.parentId], foreignColumns: [t.projectId, t.id] }).onDelete('set null'),
  index().on(t.projectId, t.status),
  // Match JavaScript trim's whitespace, including Unicode, on both drivers.
  check('tasks_status_reason', sql`case when ${t.status} in ${sqlList(REASON_STATUSES)}
    then ${t.statusReason} is not null and btrim(${t.statusReason}, U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF') <> ''
    else ${t.statusReason} is null end`),
  check('tasks_pr_complete', sql`(${t.prNumber} is null) = (${t.prUrl} is null)`),
  check('tasks_integration_protocol', sql`${t.integrationProtocol} >= 0 and (${t.integrationProtocol} = 0 or (${t.prNumber} is null and ${t.parentId} is not null and ${t.type}::text in ${sqlList(CODE_TASK_TYPES)}))`),
  // A parent has sub-tasks, not work of its own (D31)
  check('tasks_parent_shape', sql`${t.status} <> 'parent' or (${t.parentId} is null and ${t.prNumber} is null and ${t.leaseRunId} is null)`),
  // Every parent has a delivery. A task a proposed plan will promote has its
  // delivery before it becomes a parent.
  check('tasks_delivery_on_parent', sql`${t.status} <> 'parent' or ${t.deliveryReviewMode} is not null`),
  check('tasks_number_unless_unlisted', sql`${t.number} is not null or ${t.status} = 'parent'`),
  index('tasks_deliveries_index').on(t.projectId).where(sql`${t.deliveryReviewMode} is not null`),
  index().on(t.parentId),
  index().on(t.leaseRunId),
  check('tasks_counters_non_negative', sql`${t.reviewRounds} >= 0 and ${t.failedRuns} >= 0 and ${t.leaseEpoch} >= 0`),
  // A lease is either fully held or fully released
  check('tasks_lease_complete', sql`(${t.leaseRunId} is null) = (${t.leaseExpiresAt} is null)
    and (${t.leaseRunId} is null) = (${t.leaseRole} is null)`)
])

// Each criterion must be individually verifiable (PRD §4.3)
export const acceptanceCriteria = factory.table('acceptance_criteria', {
  checkedByHuman: boolean().notNull().default(false),
  id: uuid().primaryKey().defaultRandom(),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  text: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt()
}, t => [index().on(t.taskId, t.position), unique('criteria_task_id_unique').on(t.taskId, t.id)])

// `taskId` depends on `dependsOnId`. Cycles are rejected by core before writing.
// Both ends are keyed through projectId, so an edge can't cross projects.
export const taskDependencies = factory.table('task_dependencies', {
  projectId: uuid().notNull(),
  taskId: uuid().notNull(),
  dependsOnId: uuid().notNull(),
  createdAt: createdAt()
}, t => [
  primaryKey({ columns: [t.taskId, t.dependsOnId] }),
  index().on(t.dependsOnId),
  foreignKey({ name: 'task_dependencies_task_same_project_fk', columns: [t.projectId, t.taskId], foreignColumns: [tasks.projectId, tasks.id] }).onDelete('cascade'),
  foreignKey({ name: 'task_dependencies_depends_on_same_project_fk', columns: [t.projectId, t.dependsOnId], foreignColumns: [tasks.projectId, tasks.id] }).onDelete('cascade'),
  check('task_dependencies_not_self', sql`${t.taskId} <> ${t.dependsOnId}`)
])

export const comments = factory.table('comments', {
  id: uuid().primaryKey().defaultRandom(),
  taskId: uuid().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  author: actor('author'),
  body: text().notNull(),
  // Agents read pinned comments before implementing or revising (PRD §4.7)
  pinned: boolean().notNull().default(false),
  createdAt: createdAt()
}, t => [index().on(t.taskId)])
