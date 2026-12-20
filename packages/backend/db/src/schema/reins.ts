import { sql } from 'drizzle-orm'
import { DEFAULT_AGENT_RUNTIME, PLAN_MESSAGE_KINDS_BY_ROLE, type PlanMessageKind, type PlanMessageRole, type PmAction } from '@corral/core'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn
} from 'drizzle-orm/pg-core'
import { actor, createdAt, sqlList, sqlLiteral, updatedAt } from './columns.ts'
// Import cycle with plans.ts: a message names the plan it proposed, and a plan
// the conversation it's in. See schema.ts.
import { plans } from './plans.ts'
import { projects } from './projects.ts'
import { reins } from './schemas.ts'

// Reins, the agent app (D36): conversations with the agent, their messages,
// the agent's turns, and the agent itself. These were Factory's Plan sessions.

// A conversation with the agent (D9, D30, design/plan.md), global or in one
// project. The agent CLI's session ID is only a cache: the messages here are
// the source of truth, and a lost session is reseeded from them.
export const conversations = reins.table('conversations', {
  id: uuid().primaryKey().defaultRandom(),
  parentSessionId: uuid().references((): AnyPgColumn => conversations.id, { onDelete: 'set null' }),
  projectId: uuid().references(() => projects.id, { onDelete: 'cascade' }),
  title: text().notNull(),
  agentSessionId: text(),
  // The agent's runtime for this conversation (D18), picked in the composer
  // and locked once it has messages: an agent session ID only resumes on the
  // vendor that made it
  runtime: text().notNull().default(DEFAULT_AGENT_RUNTIME),
  model: text(),
  // Set when a turn finishes (and for the delivery delivery summary, D11);
  // cleared when the human opens the conversation or sends a message
  unread: boolean().notNull().default(false),
  // Set when its plan is approved; a new human message reopens it
  closedAt: timestamp({ withTimezone: true }),
  createdBy: actor('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt()
}, t => [index().on(t.projectId, t.updatedAt), unique('sessions_project_id_unique').on(t.projectId, t.id)])

export const messages = reins.table('messages', {
  senderSessionId: uuid().references(() => conversations.id, { onDelete: 'set null' }),
  senderTitle: text(),
  id: uuid().primaryKey().defaultRandom(),
  sessionId: uuid().notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  // Questions are PM messages flagged as such
  role: text().$type<PlanMessageRole>().notNull(),
  kind: text().$type<PlanMessageKind>().notNull().default('message'),
  text: text().notNull(),
  // A confirm card: the app tool it calls, with what it agreed to (D30, D36)
  pendingAction: jsonb().$type<PmAction>(),
  // A question's suggested answer and answer choices (ask_question)
  recommendation: text(),
  options: jsonb().$type<string[]>(),
  // A plan Factory saved for propose_plan (proposals stay Factory's, D36)
  planId: uuid().references((): AnyPgColumn => plans.id, { onDelete: 'set null' }),
  // The turn that wrote it: a Reins turn, or a Factory PM run from before
  // Reins had its own (D36), so no foreign key
  runId: uuid(),
  createdAt: createdAt()
}, t => [
  index().on(t.sessionId, t.createdAt),
  index().on(t.runId),
  // Migration 0044 diagnosed history and added these NOT VALID for future
  // writes. History stays as written and toMessage reads it
  check('messages_role_kind', sql.join(Object.entries(PLAN_MESSAGE_KINDS_BY_ROLE).map(([role, kinds]) => kinds.length === 1
    ? sql`(${t.role} = ${sqlLiteral(role)} and ${t.kind} = ${sqlLiteral(kinds[0]!)})`
    : sql`(${t.role} = ${sqlLiteral(role)} and ${t.kind} in ${sqlList(kinds)})`), sql` or `)),
  check('messages_question_fields', sql`${t.kind} = 'question' or (${t.recommendation} is null and ${t.options} is null)`)
])

export const TURN_STATES = ['queued', 'running', 'ended'] as const
export type TurnState = typeof TURN_STATES[number]

// How a turn ended, as the runner said (@corral/stable/agent's AgentExit), or
// as Reins decided when it lost the turn
export type TurnExit = { kind: string, [key: string]: unknown }

export interface TurnUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number | null
}

// One agent turn (D36, docs/reins.md §2): queued until a runner can take it,
// then sent with agent.start, fenced by its epoch, and ended. Its transcript
// is kept on the row: Reins has no blob store of its own.
export const turns = reins.table('turns', {
  id: uuid().primaryKey().defaultRandom(),
  conversationId: uuid().notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  state: text().$type<TurnState>().notNull().default('queued'),
  // Where it was placed, and the runner's name then
  runnerId: text(),
  runnerName: text(),
  // The fencing token: what the runner says about the turn carries it
  epoch: integer().notNull().default(1),
  // The CLI session it ran in, which the conversation resumes next time
  agentSessionId: text(),
  runtime: text().notNull(),
  model: text(),
  // The prompts, held while it's queued and cleared once it's sent
  prompt: text(),
  fallbackPrompt: text(),
  // Renewed by heartbeats that list it; a turn whose runner stopped saying so ends
  leaseExpiresAt: timestamp({ withTimezone: true }),
  exit: jsonb().$type<TurnExit>(),
  error: text(),
  timings: jsonb().$type<Record<string, unknown>>(),
  usage: jsonb().$type<TurnUsage>(),
  events: jsonb().$type<unknown[]>().notNull().default([]),
  createdAt: createdAt(),
  startedAt: timestamp({ withTimezone: true }),
  endedAt: timestamp({ withTimezone: true })
}, t => [
  index().on(t.conversationId, t.createdAt),
  index('turns_live_index').on(t.state).where(sql`${t.state} <> 'ended'`),
  check('turns_state', sql`${t.state} in ${sqlList(TURN_STATES)}`),
  check('turns_ended_at_matches_state', sql`(${t.state} = 'ended') = (${t.endedAt} is not null)`)
])

// The agent (Juno): one row. Its runtime is each conversation's default, and
// a pause or a usage limit holds every turn back (D3).
export const reinsAgent = reins.table('agent', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  runtime: text().notNull().default(DEFAULT_AGENT_RUNTIME),
  model: text(),
  paused: boolean().notNull().default(false),
  // Set when a usage limit is hit; turns wait until then (D3)
  pausedUntil: timestamp({ withTimezone: true }),
  // A blob hash in Factory's store, from when Juno was Factory's agent
  avatarBlob: text(),
  avatarContentType: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt()
}, t => [check('agent_avatar_paired', sql`(${t.avatarBlob} is null) = (${t.avatarContentType} is null)`)])

export type ConversationRow = typeof conversations.$inferSelect
export type MessageRow = typeof messages.$inferSelect
export type TurnRow = typeof turns.$inferSelect
export type ReinsAgentRow = typeof reinsAgent.$inferSelect
