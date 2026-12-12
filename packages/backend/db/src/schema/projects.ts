import { DEFAULT_LIMITS, PROJECT_PREFIX_PATTERN } from '@corral/core'
import { sql } from 'drizzle-orm'
import { boolean, check, integer, text, uuid } from 'drizzle-orm/pg-core'
import { createdAt, sqlLiteral, updatedAt } from './columns.ts'
import { taskReviewMode, mergeMethod } from './enums.ts'
import { factory } from './schemas.ts'

// One project per Git repository (PRD §4.1, D13)
export const projects = factory.table('projects', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  // Task IDs are PREFIX-NUMBER; prefixes are unique across projects (D13)
  prefix: text().notNull().unique(),
  nextTaskNumber: integer().notNull().default(1),
  thumbnailColor: text(),
  // sha256 of an uploaded image in the blob store; replaces the colour
  thumbnailBlob: text(),
  // GitHub `owner/name`. Unique: the repository ownership lock (PRD §7.1, D13)
  repository: text().notNull().unique(),
  defaultBranch: text().notNull(),
  mergeMethod: mergeMethod().notNull().default('squash'),
  requiredChecks: text().array().notNull().default(sql`'{}'::text[]`),
  paused: boolean().notNull().default(false),
  // Default for each new task's human-review flag (D5)
  humanReviewDefault: boolean().notNull().default(false),
  // The review mode of each new delivery a plan doesn't give one (D27)
  defaultReviewMode: taskReviewMode().notNull().default('parent'),
  reviewRoundCap: integer().notNull().default(DEFAULT_LIMITS.reviewRoundCap),
  failedRunCap: integer().notNull().default(DEFAULT_LIMITS.failedRunCap),
  createdAt: createdAt(),
  updatedAt: updatedAt()
}, t => [
  check('projects_prefix_format', sql`${t.prefix} ~ ${sqlLiteral(PROJECT_PREFIX_PATTERN.source)}`),
  check('projects_caps_positive', sql`${t.reviewRoundCap} > 0 and ${t.failedRunCap} > 0`)
])
