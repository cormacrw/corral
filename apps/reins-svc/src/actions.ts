import type { AppToolbox } from '@corral/app-tools'
import { failureReason, notFound, requireHuman, type PlanMessage, type PmActionDecision } from '@corral/contracts'
import { clip, type Actor, type PmAction } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, eq, sql } from 'drizzle-orm'
import { ToolError, type Conversations } from './conversations.ts'
import { insertMessage, toMessage, touchConversation } from './state.ts'
import { turnContext } from './tool-context.ts'

const { conversations, messages } = schema

// What a card proposes: an app's tool, called again on Confirm (D30, D36)
export interface Card {
  app: string
  tool: string
  input: Record<string, unknown>
  summary: string
  // The tool's own binding, handed back unchanged
  prepared?: unknown
}

interface ActionsDeps {
  db: Database
  conversations: Pick<Conversations, 'publish' | 'messageSaved'>
  toolbox: Pick<AppToolbox, 'call' | 'toolsets'>
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// What a card from before Reins agreed to, in the binding Factory's tools
// check now: its target and its words (factory-tools.ts)
function preparedOf(action: PmAction): unknown {
  return action.prepared ?? { targetId: action.targetId, summary: action.summary }
}

// Every confirm card's lifecycle. Its message is also the durable record of
// the pending action, so the card survives reloads and restarts. Nothing
// happens until the human confirms; Confirm calls the tool's app again with
// `confirmed: true`, and the app checks the card still says what it would do.
export class Actions {
  #d: ActionsDeps

  constructor(deps: ActionsDeps) {
    this.#d = deps
  }

  // A card that was being confirmed when Reins stopped can't be known to have acted
  async recoverInterrupted(): Promise<void> {
    const { db } = this.#d
    const rows = await db.select().from(messages).where(sql`${messages.pendingAction}->>'status' = 'executing'`)
    for (const row of rows) {
      const error = 'Confirmation was interrupted by a server restart. Check Activity before proposing this action again.'
      await db.transaction(async (tx) => {
        await tx.update(messages).set({ pendingAction: { ...row.pendingAction!, status: 'failed', error } }).where(eq(messages.id, row.id))
        await insertMessage(tx, row.sessionId, { role: 'pm', kind: 'action_result', text: `${row.pendingAction!.summary}: ${error}` })
        await touchConversation(tx, row.sessionId, { unread: true })
      })
    }
  }

  async propose(conversationId: string, turnId: string, card: Card) {
    const action: PmAction = { app: card.app, tool: card.tool, input: card.input, summary: oneLine(card.summary), status: 'pending', targetId: null, error: null, result: null, ...(card.prepared !== undefined && { prepared: card.prepared }) }
    const message = await this.#d.db.transaction(async (tx) => {
      const [conversation] = await tx.select().from(conversations).where(eq(conversations.id, conversationId)).for('update')
      if (!conversation || conversation.closedAt) throw new ToolError('This conversation is closed or no longer exists')
      const row = await insertMessage(tx, conversationId, { role: 'pm', kind: 'confirmation', text: action.summary }, { runId: turnId, pendingAction: action })
      await touchConversation(tx, conversationId, { unread: true })
      return row
    })
    this.#d.conversations.messageSaved(message)
    await this.#d.conversations.publish(conversationId)
    return { confirmationPending: true, actionId: message.id, summary: action.summary, message: 'Confirmation is pending. Nothing has changed. Finish your turn; the human can Confirm or Cancel in the conversation.' }
  }

  async resolve(conversationId: string, actionId: string, decision: PmActionDecision, actor: Actor): Promise<PlanMessage> {
    requireHuman(actor)
    const { db } = this.#d
    const [row] = await db.select().from(messages).where(and(eq(messages.id, actionId), eq(messages.sessionId, conversationId)))
    if (!row?.pendingAction || !row.runId) throw notFound()
    if (row.pendingAction.status !== 'pending') return toMessage(row)
    const action: PmAction = { ...row.pendingAction }
    // Claim durably before executing outside a transaction: the app's tool has
    // its own transactions and effects. A lost HTTP response or a competing
    // click cannot run the action a second time.
    const [claimed] = await db.update(messages).set({ pendingAction: { ...action, status: 'executing' } })
      .where(and(eq(messages.id, actionId), sql`${messages.pendingAction}->>'status' = 'pending'`)).returning()
    if (!claimed) {
      const [current] = await db.select().from(messages).where(eq(messages.id, actionId))
      if (!current) throw notFound()
      return toMessage(current)
    }
    const [conversation] = await db.select().from(conversations).where(eq(conversations.id, conversationId))
    if (!conversation) throw notFound()
    if (decision === 'cancel') {
      action.status = 'cancelled'
    } else if (conversation.closedAt) {
      action.status = 'failed'
      action.error = 'This conversation is closed'
    } else {
      try {
        const context = await turnContext(this.#d.toolbox, conversation, row.runId, { ...actor, viaPm: { sessionId: conversationId, runId: row.runId } })
        const outcome = await this.#d.toolbox.call(action.tool, action.input, context, true, preparedOf(action))
        if (outcome.ok === true) {
          action.status = 'confirmed'
          action.result = outcome.result
        } else {
          action.status = 'failed'
          action.error = outcome.ok ? 'The tool asked for confirmation again' : outcome.error
        }
      } catch (error) {
        action.status = 'failed'
        action.error = failureReason(error)
      }
    }
    const resultText = action.result === undefined ? 'ok' : typeof action.result === 'string' ? action.result : JSON.stringify(action.result)
    const text = decision === 'cancel'
      ? `Cancelled: ${action.summary}. Nothing was changed.`
      : action.status === 'failed'
        ? `Could not confirm: ${action.summary}. ${action.error}`
        : `Confirmed: ${action.summary}. ${clip(resultText, 4000)}`
    const resolved = await db.transaction(async (tx) => {
      // Removing the conversation's own project took the conversation with it
      const [alive] = await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId))
      if (!alive) return null
      const [message] = await tx.update(messages).set({ pendingAction: action }).where(eq(messages.id, actionId)).returning()
      const result = await insertMessage(tx, conversationId, { role: 'pm', kind: 'action_result', text })
      await touchConversation(tx, conversationId, { unread: true })
      return { message: message!, result }
    })
    if (!resolved) return toMessage({ ...row, pendingAction: action })
    const message = this.#d.conversations.messageSaved(resolved.message)
    this.#d.conversations.messageSaved(resolved.result)
    await this.#d.conversations.publish(conversationId)
    return message
  }
}
