import { callTool, defineTool, toolSpec, type AppTool, type AppToolbox, type AppToolContext } from '@corral/app-tools'
import { ApiFailure, toolDefinition, type PmTool } from '@corral/contracts'
import type { Actor, AgentRuntime } from '@corral/core'
import { schema, type Database, type TurnRow } from '@corral/db'
import type { AppToolSpec } from '@corral/stable-protocol/agent'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Actions } from './actions.ts'
import { ToolError, type Conversations } from './conversations.ts'
import type { FactoryLink } from '@corral/contracts/app-links'
import { findConversation, insertMessage } from './state.ts'
import { REINS_TOOLSET, turnContext } from './tool-context.ts'
import { REINS_APP } from '@corral/contracts/app-links'

const { conversations, projects } = schema

interface ReinsToolsDeps {
  db: Database
  conversations: Conversations
  actions: Pick<Actions, 'propose'>
  // Every app's tools: Factory's, Stable's and any other's (D35)
  toolbox: Pick<AppToolbox, 'specs' | 'spec' | 'call' | 'toolsets'>
  factory(): FactoryLink
}

// A tool result that names something its app saved for the conversation to
// show: Factory's propose_plan returns its plan this way (D36)
const attachmentSchema = z.object({ app: z.string(), kind: z.literal('plan'), id: z.uuid(), text: z.string() })

// Who the agent is in a call: Juno, in this turn and conversation
function agentActor(turn: TurnRow): Actor {
  return { kind: 'agent', role: 'pm', runId: turn.id, sessionId: turn.conversationId }
}

const definition = (tool: PmTool) => {
  const { description, input } = toolDefinition('pm', tool)
  return { name: tool, description, input: z.object(input) }
}

// Reins' own words for a refusal from its services, as Factory's tools give them
async function refusals<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ApiFailure) throw new ToolError(`Corral refused this: ${JSON.stringify(error.body)}`)
    throw error
  }
}

// Juno's tools (D30, D36): Reins' own, which work on the conversations, and
// every app's catalogue through the toolbox. A call that needs the human
// becomes a confirm card.
export class ReinsTools {
  #d: ReinsToolsDeps
  readonly own: AppTool[]

  constructor(deps: ReinsToolsDeps) {
    this.#d = deps
    this.own = this.#ownTools()
  }

  // What each turn is offered: Reins' tools, then every other app's
  async specs(): Promise<AppToolSpec[]> {
    const own = this.own.map(tool => toolSpec(REINS_APP, tool))
    const names = new Set(own.map(spec => spec.name))
    return [...own, ...(await this.#d.toolbox.specs()).filter(spec => !names.has(spec.name))]
  }

  async call(turn: TurnRow, tool: string, input: unknown): Promise<unknown> {
    const conversation = await findConversation(this.#d.db, turn.conversationId)
    const context = await turnContext(this.#d.toolbox, conversation, turn.id, agentActor(turn))
    if (this.own.some(t => t.name === tool)) {
      const outcome = await callTool(this.own, { tool, input, context })
      if (outcome.ok === true) return outcome.result
      throw new ToolError(outcome.ok ? `${tool} asked for a confirmation it can't take` : outcome.error)
    }
    const spec = await this.#d.toolbox.spec(tool)
    if (!spec) throw new ToolError(`No tool named ${tool}`)
    const outcome = await this.#d.toolbox.call(tool, input, context)
    if (outcome.ok === 'confirm') {
      return this.#d.actions.propose(conversation.id, turn.id, { app: spec.app, tool, input: (input ?? {}) as Record<string, unknown>, summary: outcome.summary, prepared: outcome.prepared })
    }
    if (!outcome.ok) throw new ToolError(outcome.error)
    await this.#attach(turn, outcome.result)
    return outcome.result
  }

  // propose_plan's plan, shown in the conversation as the message that proposed it
  async #attach(turn: TurnRow, result: unknown): Promise<void> {
    const parsed = attachmentSchema.safeParse((result as { attachment?: unknown } | null)?.attachment)
    if (!parsed.success) return
    const { db, conversations: service } = this.#d
    const message = await db.transaction(async (tx) => {
      const row = await insertMessage(tx, turn.conversationId, { role: 'pm', kind: 'message', text: parsed.data.text }, { planId: parsed.data.id, runId: turn.id })
      await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, turn.conversationId))
      return row
    })
    service.messageSaved(message)
    // The conversation now needs approval: its Inbox item moves up (D11)
    await service.publish(turn.conversationId, turn.id)
  }

  #ownTools(): AppTool[] {
    const { db, conversations: service } = this.#d
    const actor = (context: AppToolContext) => context.actor as Actor
    const turnOf = (context: AppToolContext) => context.caller.kind === 'run' ? context.caller.runId : null
    // Reins' tools are only offered in its conversations
    const conversationOf = (context: AppToolContext) => {
      if (!context.conversationId) throw new ToolError('This tool works in a Reins conversation')
      return context.conversationId
    }
    return [
      defineTool({
        ...definition('ask_question'),
        confirm: 'never',
        toolset: REINS_TOOLSET,
        run: async (input, context) => {
          const { question, recommendation, options, retryOptions } = input as { question: string, recommendation?: string, options?: string[], retryOptions?: string[] }
          if (retryOptions?.some(choice => ![...(options ?? []), recommendation].includes(choice))) throw new ToolError('retryOptions must name exact answer options or the recommendation.')
          // The conversation now has a question: its Inbox item moves up (D11)
          const message = await service.post(conversationOf(context), { role: 'pm', kind: 'question', text: question, recommendation, options }, { runId: turnOf(context), unread: false })
          await this.#d.factory().questionAsked(conversationOf(context), message.id, retryOptions ?? [])
          return { ok: true, message: 'The question is shown to the human. Finish your turn; their answer arrives as the next message.' }
        }
      }),
      defineTool({
        ...definition('start_thread'),
        confirm: 'never',
        toolset: REINS_TOOLSET,
        run: async (input, context) => refusals(async () => {
          const { title, project, message, runtime } = input as { title: string, project?: string, message: string, runtime?: AgentRuntime }
          let projectId: string | null = null
          if (project) {
            const [found] = await db.select({ id: projects.id }).from(projects).where(eq(projects.slug, project))
            if (!found) throw new ToolError(`Unknown project: ${project}`)
            projectId = found.id
          }
          return service.start(projectId, { text: message, title, parentSessionId: conversationOf(context), ...(runtime && { runtime }) }, actor(context))
        })
      }),
      defineTool({
        ...definition('list_threads'),
        confirm: 'never',
        toolset: REINS_TOOLSET,
        run: async () => {
          const [sessions, all] = await Promise.all([
            service.list(),
            db.select({ id: projects.id, slug: projects.slug }).from(projects)
          ])
          const slugs = new Map(all.map(p => [p.id, p.slug]))
          return sessions.map(s => ({ ...s, project: s.projectId ? slugs.get(s.projectId) ?? null : null, running: s.activeRunId !== null }))
        }
      }),
      defineTool({
        ...definition('read_thread'),
        confirm: 'never',
        toolset: REINS_TOOLSET,
        run: async input => refusals(async () => {
          const { threadId, limit } = input as { threadId: string, limit: number }
          const { messages, ...session } = await service.get(threadId)
          return { ...session, messages: messages.slice(-limit).reverse() }
        })
      }),
      defineTool({
        ...definition('message_thread'),
        confirm: 'never',
        toolset: REINS_TOOLSET,
        run: async (input, context) => refusals(async () => {
          const { threadId, message } = input as { threadId: string, message: string }
          return service.message(threadId, { text: message, senderSessionId: conversationOf(context) }, actor(context))
        })
      }),
      defineTool({
        ...definition('close_thread'),
        confirm: 'never',
        toolset: REINS_TOOLSET,
        run: async (input, context) => refusals(() => service.close((input as { threadId: string }).threadId, actor(context)))
      })
    ]
  }
}
