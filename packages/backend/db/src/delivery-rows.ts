import { integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { alias } from 'drizzle-orm/pg-core'
import { actor } from './schema/columns.ts'
import { deliveryReviewState, taskPriority, taskReviewMode, taskStatus } from './schema/enums.ts'
import { factory } from './schema/schemas.ts'

// A parent task's delivery (D31), read and written as a record of its own:
// the parent's row in `tasks`, with its `delivery_*` columns under the names
// a delivery's code uses. The SQL alias keeps it apart from `tasks` when a
// query joins the two. Selects, joins and updates only: a parent is created
// and deleted as a task. Not in schema.ts, so drizzle-kit sees one tasks
// table. A query listing deliveries filters on `reviewMode`, which only a
// parent (or a task a proposed plan will promote) has.
const deliveryColumns = factory.table('tasks', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id').notNull(),
  // Null on an unlisted parent: one task delivering alone
  number: integer('number'),
  status: taskStatus('status').notNull(),
  title: text('title').notNull(),
  // The parent's rich text; richTextToMarkdown reads it
  description: jsonb('description'),
  priority: taskPriority('priority').notNull(),
  createdBy: actor('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  reviewMode: taskReviewMode('delivery_review_mode').notNull(),
  branch: text('delivery_branch'),
  prNumber: integer('delivery_pr_number'),
  prHeadSha: text('delivery_pr_head_sha'),
  approvedHeadSha: text('delivery_approved_head_sha'),
  approvedBaseSha: text('delivery_approved_base_sha'),
  reviewState: deliveryReviewState('delivery_review_state'),
  syncError: text('delivery_sync_error'),
  syncRetriedAt: timestamp('delivery_sync_retried_at', { withTimezone: true }),
  mergeCommitSha: text('delivery_merge_commit_sha'),
  mergedAt: timestamp('delivery_merged_at', { withTimezone: true }),
  updatedAt: timestamp('delivery_updated_at', { withTimezone: true }).notNull()
})

export const deliveries = alias(deliveryColumns, 'deliveries')
