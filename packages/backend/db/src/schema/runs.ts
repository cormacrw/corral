import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
  type AnyPgColumn
} from 'drizzle-orm/pg-core'
import { ACTIVE_RUN_STATES, DEFAULT_AGENT_RUNTIME, DESIGNER_RUN_OUTCOMES, DEVELOPER_RUN_OUTCOMES, DELIVERY_RUN_ROLES, PM_RUN_OUTCOMES, REVIEWER_RUN_OUTCOMES, TERMINAL_RUN_STATES, type DeliveryFixKind, type RebaseReview, type RetryContext, type RunSessionStart, type RunTimings } from '@corral/core'
import { createdAt, sqlList, updatedAt } from './columns.ts'
import { agentRole, runOutcome, runState } from './enums.ts'
// A historical PM run belongs to a Reins conversation (D36)
import { conversations } from './reins.ts'
import { projects } from './projects.ts'
// Import cycle with tasks.ts: see the note there
import { tasks } from './tasks.ts'
import { factory } from './schemas.ts'

// Global agents serving every project (D13), e.g. Juno, Atlas, Vera
export const agents = factory.table('agents', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull().unique(),
  role: agentRole().notNull(),
  runtime: text().notNull().default(DEFAULT_AGENT_RUNTIME),
  model: text(),
  // Applies across all projects (D13)
  concurrency: integer().notNull().default(1),
  paused: boolean().notNull().default(false),
  // The periodic tick starts work for this agent at most this often; events
  // such as plan approval still start it right away. Null means every tick.
  wakeIntervalSeconds: integer(),
  // Set when a usage limit is hit; the group resumes after it (D3)
  pausedUntil: timestamp({ withTimezone: true }),
  // Profile picture: a blob hash and its image type, or none
  avatarBlob: text(),
  avatarContentType: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt()
}, t => [
  check('agents_avatar_paired', sql`(${t.avatarBlob} is null) = (${t.avatarContentType} is null)`),
  check('agents_concurrency_positive', sql`${t.concurrency} > 0`),
  check('agents_wake_interval_positive', sql`${t.wakeIntervalSeconds} > 0`)
])

const terminalStates = sqlList(TERMINAL_RUN_STATES)

// One agent session (PRD §4.5). PM recovery turns link to their task.
export const runs = factory.table('runs', {
  runnerId: text(),
  // The runner's name when the run was placed on it, shown on the run
  runnerName: text(),
  id: uuid().primaryKey().defaultRandom(),
  // Shown as #128 in the UI (D13)
  number: bigint({ mode: 'number' }).notNull().generatedAlwaysAsIdentity().unique(),
  agentId: uuid().notNull().references(() => agents.id),
  projectId: uuid().references(() => projects.id, { onDelete: 'cascade' }),
  taskId: uuid(),
  // Integration reviews belong to a delivery, independently of task reviews.
  parentId: uuid().references((): AnyPgColumn => tasks.id, { onDelete: 'cascade' }),
  leaseExpiresAt: timestamp({ withTimezone: true }),
  role: agentRole().notNull(),
  state: runState().notNull().default('queued'),
  outcome: runOutcome(),
  // The lease epoch this run was given; writes carrying another epoch are stale
  leaseEpoch: integer(),
  // The agent CLI's own session, so PM turns can resume it (D9)
  agentSessionId: text(),
  // PM turns belonged to a conversation instead of a task. Reins runs them
  // now (D36); these are Factory's PM runs from before.
  planSessionId: uuid().references((): AnyPgColumn => conversations.id, { onDelete: 'set null' }),
  // The commit a developer run pushed, or a reviewer run reviewed
  headSha: text(),
  // Inputs at dispatch, for detecting completed failures with no progress.
  retryContext: jsonb().$type<RetryContext>(),
  review: text().$type<RebaseReview>(),
  conflictedFiles: jsonb().$type<string[]>(),
  // A round keeping a PR healthy (D29): what started it, on a task or a delivery,
  // the operation of a developer run on a delivery, what the developer reported
  // and whether that work was reviewed again
  fixKind: text().$type<DeliveryFixKind>(),
  operationId: uuid(),
  behaviourChanged: boolean(),
  reReviewed: boolean(),
  summary: text(),
  error: text(),
  // Known reset time when the outcome is rate_limited (D3)
  rateLimitResetAt: timestamp({ withTimezone: true }),
  // sha256 of the JSONL transcript in the blob store; transcripts never go in the database (D8)
  transcriptBlob: text(),
  inputTokens: integer(),
  // Null when the runtime doesn't report them, and on runs from before they
  // were stored, whose inputTokens include them
  cacheWriteTokens: integer(),
  cacheReadTokens: integer(),
  outputTokens: integer(),
  // How an author run's agent session began; null on other runs and older ones
  sessionStart: text().$type<RunSessionStart>(),
  // Phase and tool timings from the runner; null from older runners
  timings: jsonb().$type<RunTimings>(),
  queuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp({ withTimezone: true }),
  endedAt: timestamp({ withTimezone: true })
}, t => [
  foreignKey({ name: 'runs_task_same_project_fk', columns: [t.projectId, t.taskId], foreignColumns: [tasks.projectId, tasks.id] }).onDelete('cascade'),
  index().on(t.taskId),
  index().on(t.parentId),
  index().on(t.agentId, t.state),
  index().on(t.agentId, t.queuedAt),
  index().on(t.planSessionId),
  index().on(t.projectId),
  // The few live runs among many finished ones
  index('runs_active_number_index').on(t.number)
    .where(sql`${t.state} in ${sqlList(ACTIVE_RUN_STATES)}`),
  check('runs_task_unless_pm', sql`${t.taskId} is not null or ${t.role} = 'pm' or (${t.parentId} is not null and ${t.role} in ${sqlList(DELIVERY_RUN_ROLES)})`),
  // A PM turn may link to its recovery task, but never a delivery; a designer never
  // to a delivery, and a reviewer or developer to one or the other. planSessionId isn't checked: it
  // goes null when its session is deleted.
  // Roles as text too: designer is added in the same migration batch on a new database
  check('runs_role_context', sql`case ${t.role}::text
    when 'pm' then ${t.parentId} is null
    when 'designer' then ${t.parentId} is null
    else ${t.taskId} is null or ${t.parentId} is null
  end`),
  check('runs_ended_at_matches_state', sql`(${t.state} in ${terminalStates}) = (${t.endedAt} is not null)`),
  check('runs_outcome_only_when_ended', sql`${t.outcome} is null or ${t.state} in ${terminalStates}`),
  // As text: a migration can't use an enum value added in its own transaction
  check('runs_outcome_matches_role', sql`${t.outcome} is null or case ${t.role}::text
    when 'developer' then ${t.outcome}::text in ${sqlList(DEVELOPER_RUN_OUTCOMES)}
    when 'designer' then ${t.outcome}::text in ${sqlList(DESIGNER_RUN_OUTCOMES)}
    when 'reviewer' then ${t.outcome}::text in ${sqlList(REVIEWER_RUN_OUTCOMES)}
    else ${t.outcome}::text in ${sqlList(PM_RUN_OUTCOMES)}
  end`)
])
