import { sql } from 'drizzle-orm'
import { check, integer, jsonb, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { PULL_REQUEST_GUIDE_STATUSES, type PullRequestGuideStatus, type PullRequestGuideStep } from '@corral/core'
import { sqlList, updatedAt } from './columns.ts'
import { projects } from './projects.ts'
import { factory } from './schemas.ts'

// One guide per project PR, for the head commit it was made for. A new push
// leaves it in place; the reader asks for a new one.
export const pullRequestGuides = factory.table('pull_request_guides', {
  projectId: uuid().notNull().references(() => projects.id, { onDelete: 'cascade' }),
  prNumber: integer().notNull(),
  status: text().$type<PullRequestGuideStatus>().notNull(),
  headSha: text(),
  steps: jsonb().$type<PullRequestGuideStep[]>().notNull().default([]),
  error: text(),
  generatedAt: timestamp({ withTimezone: true }),
  updatedAt: updatedAt()
}, t => [
  primaryKey({ columns: [t.projectId, t.prNumber] }),
  check('pull_request_guides_status', sql`${t.status} in ${sqlList(PULL_REQUEST_GUIDE_STATUSES)}`)
])
