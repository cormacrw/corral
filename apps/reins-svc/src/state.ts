import { notFound, planMessageFields, type NewPlanMessageFields, type PlanMessage, type PlanSession } from '@corral/contracts'
import type { AgentRuntime, PmAction } from '@corral/core'
import { schema, type ConversationRow, type Executor, type MessageRow } from '@corral/db'
import { and, asc, desc, eq, inArray, ne, notInArray, or } from 'drizzle-orm'

// Reins' conversations as the API shows them, and the one way messages are
// written (D9, D11, D36). Read by Reins itself, and by Factory, which shares
// the database, for the Inbox's recovery items.

const { conversations, messages, plans, turns } = schema

export interface MessageLinks {
  planId?: string
  // The turn that wrote it
  runId?: string | null
  senderSessionId?: string | null
  senderTitle?: string | null
  pendingAction?: PmAction
}

// Every message is written here, so its fields match its role and kind
export async function insertMessage(db: Executor, conversationId: string, fields: NewPlanMessageFields, links: MessageLinks = {}): Promise<MessageRow> {
  const [row] = await db.insert(messages).values({ ...planMessageFields.parse(fields), sessionId: conversationId, ...links }).returning()
  return row!
}

// Rows older than the constraints aren't checked, so the role and kind are
// read defensively: anything unknown shows as a plain PM message, and only a
// PM question keeps its question fields.
export function toMessage(row: MessageRow): PlanMessage {
  const message = {
    id: row.id,
    sessionId: row.sessionId,
    senderSessionId: row.senderSessionId,
    senderTitle: row.senderTitle,
    text: row.text,
    pendingAction: row.pendingAction,
    planId: row.planId,
    runId: row.runId,
    createdAt: row.createdAt.toISOString()
  }
  if (row.role === 'human') return { ...message, role: 'human', kind: 'message', recommendation: null, options: null }
  if (row.role === 'thread') return { ...message, role: 'thread', kind: row.kind === 'notification' ? 'notification' : 'message', recommendation: null, options: null }
  if (row.kind === 'question') return { ...message, role: 'pm', kind: 'question', recommendation: row.recommendation, options: row.options }
  return { ...message, role: 'pm', kind: row.kind === 'error' || row.kind === 'confirmation' || row.kind === 'action_result' ? row.kind : 'message', recommendation: null, options: null }
}

// Something happened in the conversation, inside the writer's transaction.
// `unread` when it's something new for the human to read; child threads'
// activity isn't (D11).
export async function touchConversation(db: Executor, conversationId: string, { unread }: { unread: boolean }): Promise<void> {
  await db.update(conversations).set({ updatedAt: new Date(), ...(unread && { unread: true }) }).where(eq(conversations.id, conversationId))
}

// What a conversation is waiting on. A question or a proposed plan comes with
// its row, so the status can't be shown without it.
export type ConversationAttention =
  | { status: 'needs_approval', plan: typeof plans.$inferSelect }
  | { status: 'question', question: MessageRow }
  // The agent's last turn ended in an error. Nothing retries a turn, so the
  // conversation waits on the human's message or closing it, read or not (D11).
  | { status: 'failed', failure: MessageRow }
  | { status: 'none' }

export interface ConversationState {
  session: PlanSession
  attention: ConversationAttention
}

export async function conversationState(db: Executor, row: ConversationRow, activeTurnId?: string | null): Promise<ConversationState> {
  return (await conversationStates(db, [row], activeTurnId))[0]!
}

// One state per row. `activeTurnId` is the caller's own knowledge of one
// conversation's turn; otherwise each is read. A proposed plan is Factory's
// (D36), read from the same database.
export async function conversationStates(db: Executor, rows: ConversationRow[], activeTurnId?: string | null): Promise<ConversationState[]> {
  if (rows.length === 0) return []
  const ids = rows.map(r => r.id)
  const [lastMessages, lastConversations, lastTurns, proposedPlans, liveTurns] = await Promise.all([
    db.selectDistinctOn([messages.sessionId]).from(messages).where(inArray(messages.sessionId, ids)).orderBy(messages.sessionId, desc(messages.createdAt), desc(messages.id)),
    // Completion notices and confirm results add context; they don't change a
    // turn's outcome. A failure is only the last message otherwise: a reply
    // restored after it means the turn didn't fail.
    db.selectDistinctOn([messages.sessionId]).from(messages)
      .where(and(inArray(messages.sessionId, ids), notInArray(messages.kind, ['notification', 'action_result']))).orderBy(messages.sessionId, desc(messages.createdAt), desc(messages.id)),
    // A question stands until the human writes: the agent's closing words
    // after ask_question are a plain message and don't answer it (D11).
    db.selectDistinctOn([messages.sessionId]).from(messages)
      .where(and(inArray(messages.sessionId, ids), or(eq(messages.role, 'human'), eq(messages.kind, 'question'))))
      .orderBy(messages.sessionId, desc(messages.createdAt), desc(messages.id)),
    db.select().from(plans).where(and(inArray(plans.sessionId, ids), eq(plans.status, 'proposed'))).orderBy(asc(plans.version)),
    activeTurnId === undefined
      ? db.select({ id: turns.id, conversationId: turns.conversationId }).from(turns).where(and(inArray(turns.conversationId, ids), ne(turns.state, 'ended')))
      : []
  ])
  const lastOf = new Map(lastMessages.map(m => [m.sessionId, m]))
  const conversationOf = new Map(lastConversations.map(m => [m.sessionId, m]))
  const turnOf = new Map(lastTurns.map(m => [m.sessionId, m]))
  const proposedOf = new Map(proposedPlans.map(p => [p.sessionId, p]))
  const liveOf = new Map(liveTurns.map(t => [t.conversationId, t.id]))
  return rows.map((row) => {
    const last = lastOf.get(row.id)
    const latestConversation = conversationOf.get(row.id)
    const turn = turnOf.get(row.id)
    const proposed = proposedOf.get(row.id)
    const attention: ConversationAttention = proposed
      ? { status: 'needs_approval', plan: proposed }
      : latestConversation?.role === 'pm' && latestConversation.kind === 'error'
        ? { status: 'failed', failure: latestConversation }
        : turn?.role === 'pm' && turn.kind === 'question' ? { status: 'question', question: turn } : { status: 'none' }
    const session: PlanSession = {
      id: row.id,
      parentSessionId: row.parentSessionId,
      projectId: row.projectId,
      title: row.title,
      runtime: row.runtime as AgentRuntime,
      model: row.model,
      preview: last?.text.slice(0, 160) ?? '',
      unread: row.unread,
      closed: row.closedAt !== null,
      status: attention.status,
      activeRunId: activeTurnId === undefined ? liveOf.get(row.id) ?? null : activeTurnId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString()
    }
    return { session, attention }
  })
}

export async function findConversation(db: Executor, conversationId: string): Promise<ConversationRow> {
  const [row] = await db.select().from(conversations).where(eq(conversations.id, conversationId))
  if (!row) throw notFound()
  return row
}

// Conversations' live turns, with whether a runner has each yet: one
// waiting with no runner may never start while Juno is paused or no runner
// can take it. `first`: the conversation's first turn, which for one another
// app started (recovery triage) is that app's; later ones answer messages.
export async function liveTurns(db: Executor, conversationIds: string[]): Promise<{ id: string, conversationId: string, placed: boolean, first: boolean }[]> {
  if (conversationIds.length === 0) return []
  const [firstRows, live] = await Promise.all([
    db.selectDistinctOn([turns.conversationId], { id: turns.id }).from(turns)
      .where(inArray(turns.conversationId, conversationIds))
      .orderBy(turns.conversationId, asc(turns.createdAt), asc(turns.id)),
    db.select({ id: turns.id, conversationId: turns.conversationId, runnerId: turns.runnerId }).from(turns)
      .where(and(inArray(turns.conversationId, conversationIds), ne(turns.state, 'ended')))
      .orderBy(asc(turns.createdAt), asc(turns.id))
  ])
  const firsts = new Set(firstRows.map(r => r.id))
  return live.map(r => ({ id: r.id, conversationId: r.conversationId, placed: r.runnerId !== null, first: firsts.has(r.id) }))
}
