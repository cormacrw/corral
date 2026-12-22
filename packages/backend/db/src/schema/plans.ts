import { sql } from 'drizzle-orm'
import { PLAN_CHANGES, type Actor, type PlanTaskContent } from '@corral/core'
import {
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid
} from 'drizzle-orm/pg-core'
import { createdAt, sqlList } from './columns.ts'
import { planChange, planStatus } from './enums.ts'
import { projects } from './projects.ts'
// Reins' conversations key Factory's proposals (D36): one database, so the
// foreign key crosses schemas
import { conversations } from './reins.ts'
import { tasks } from './tasks.ts'
import { factory } from './schemas.ts'

// A versioned plan from propose_plan; its tasks live in Backlog until a
// human approves the plan (D9, D10). Proposals stay Factory's, keyed by the
// Reins conversation they were proposed in (D36). A global conversation can
// plan for any project, a project's only for that project. A foreign key can't
// say that, so migrations 0060 and 0071 enforce it with triggers on plans and
// conversations.
export const plans = factory.table('plans', {
  id: uuid().primaryKey().defaultRandom(),
  sessionId: uuid().notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  projectId: uuid().notNull().references(() => projects.id, { onDelete: 'cascade' }),
  parentId: uuid().references(() => tasks.id, { onDelete: 'set null' }),
  version: integer().notNull(),
  title: text().notNull(),
  summary: text().notNull().default(''),
  status: planStatus().notNull().default('proposed'),
  approvedBy: jsonb('approved_by').$type<Actor>(),
  approvedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt()
}, t => [
  unique('plans_session_version_unique').on(t.sessionId, t.version),
  // Superseding an approved version preserves its approval history.
  check('plans_approval_tuple', sql`(${t.approvedBy} is null) = (${t.approvedAt} is null) and (${t.status} <> 'approved' or (${t.approvedBy} is not null and ${t.approvedAt} is not null))`)
])

export const planTasks = factory.table('plan_tasks', {
  planId: uuid().notNull().references(() => plans.id, { onDelete: 'cascade' }),
  // Null once a removed task has been deleted
  taskId: uuid().references(() => tasks.id, { onDelete: 'set null' }),
  // The PM's handle inside the plan
  key: text().notNull(),
  change: planChange().notNull(),
  position: integer().notNull(),
  // Set when the item revises an existing Backlog or unclaimed Ready task (or a Draft from
  // elsewhere): the proposed edits, written to the task only on approval
  revision: jsonb().$type<PlanRevision>()
}, t => [
  primaryKey({ columns: [t.planId, t.key] }),
  index().on(t.taskId),
  // Change is a version diff, not whether this item references an existing
  // task: even an added or unchanged item can stage edits. FK deletion may
  // clear taskId later without clearing the historical revision.
  check('plan_tasks_revision_change', sql`${t.revision} is null or ${t.change} in ${sqlList(PLAN_CHANGES.filter(change => change !== 'removed'))}`)
])

export interface PlanRevision extends PlanTaskContent {
  // Null when the revised task has no delivery
  parentId: string | null
  // Task numbers in the same project
  dependsOn: number[]
  // The design version the task is pinned to, and its screens (D20). Absent
  // on revisions saved before pins existed.
  // Or a Design session's version and its components and stories (D41).
  design?: {
    designVersionId: string | null
    screens: string[]
    sessionId?: string | null
    sessionVersionId?: string | null
    sessionVersion?: number | null
    components?: { componentId: string, storyIds: string[] }[]
    sessionBranch?: string | null
    sessionCommit?: string | null
  } | null
}

// The deliveries of a plan version, by the PM's key, so a revision keeps each
// delivery it still names (a plan can span several; plans.parentId is the first)
export const planDeliveries = factory.table('plan_deliveries', {
  dependsOn: jsonb().$type<string[]>().notNull().default([]),
  planId: uuid().notNull().references(() => plans.id, { onDelete: 'cascade' }),
  // Null once the delivery has been deleted
  parentId: uuid().references(() => tasks.id, { onDelete: 'set null' }),
  key: text().notNull(),
  position: integer().notNull()
}, t => [primaryKey({ columns: [t.planId, t.key] })])
