import { ApiFailure, notFound, type NewPlanMessageFields, type PlanMessage, type PlanSession, type PlanSessionDetail } from '@corral/contracts'
import { AGENT_RUNTIMES, CHAT_MODELS, clip, errorText, parseTaskRef, taskRef, type Actor, type AgentRuntime } from '@corral/core'
import { schema, type ConversationRow, type Database, type MessageRow, type ProjectRow, type TurnRow } from '@corral/db'
import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or } from 'drizzle-orm'
import { agentHeld, ensureAgent } from './agent.ts'
import type { ReinsEvents } from './events.ts'
import type { FactoryLink, TriageState } from '@corral/contracts/app-links'
import { cleanSessionTitle, pmFallbackPrompt, pmPrompt, sessionTitlePrompt, TITLE_MAX_LENGTH, type PmHistoryMessage } from './prompts.ts'
import { conversationState, conversationStates, findConversation, insertMessage, liveTurns, toMessage, touchConversation, type MessageLinks } from './state.ts'
import type { TurnOutcome, Turns } from './turns.ts'

const { conversations, messages, projects, tasks, turns } = schema

// Thrown back to the agent as a tool error, in words it can act on
export class ToolError extends Error {}

interface ConversationsDeps {
  db: Database
  events: ReinsEvents
  turns: Turns
  factory(): FactoryLink
  now(): Date
}

function validateModel(runtime: AgentRuntime, model: string | null) {
  if (model !== null && !CHAT_MODELS[runtime].some(item => item.id === model)) {
    throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['model'], message: `Choose a model available for ${runtime}` }] })
  }
}

export interface StartInput {
  model?: string | null | undefined
  id?: string | undefined
  text: string
  taskRef?: string | undefined
  runtime?: AgentRuntime | undefined
  title?: string | undefined
  parentSessionId?: string | undefined
}

// Conversations with the agent (D9, D36, design/plan.md): starting them, the
// messages that start its turns, what each turn's end says, closing. They
// were Factory's Plan sessions; each turn is now Reins' own, on a runner's
// agent capability.
export class Conversations {
  #d: ConversationsDeps
  // Conversations whose first turn is being queued, so a second message waits
  #pendingTurns = new Set<string>()

  constructor(deps: ConversationsDeps) {
    this.#d = deps
  }

  // ── the read model ─────────────────────────────────────────────────────

  async list(): Promise<PlanSession[]> {
    const rows = await this.#d.db.select().from(conversations).orderBy(desc(conversations.updatedAt))
    return (await conversationStates(this.#d.db, rows)).map(s => s.session)
  }

  async get(conversationId: string): Promise<PlanSessionDetail> {
    const row = await findConversation(this.#d.db, conversationId)
    const rows = await this.#d.db.select().from(messages).where(eq(messages.sessionId, conversationId)).orderBy(asc(messages.createdAt))
    return {
      ...(await this.toSession(row)),
      messages: rows.map(toMessage),
      plans: await this.#d.factory().plans(conversationId)
    }
  }

  async toSession(row: ConversationRow, activeTurnId?: string | null): Promise<PlanSession> {
    return (await conversationState(this.#d.db, row, activeTurnId)).session
  }

  // Tells the web app a conversation changed: its state, unread flag or running turn
  async publish(conversationId: string, activeTurnId?: string | null): Promise<PlanSession> {
    const row = await findConversation(this.#d.db, conversationId)
    const session = await this.toSession(row, activeTurnId)
    this.#d.events.publish({ type: 'plan.session', session, ...(row.createdBy.kind === 'system' && { systemCreated: true }) })
    return session
  }

  // A message the caller's own write saved, once that write has committed
  messageSaved(row: MessageRow): PlanMessage {
    const message = toMessage(row)
    this.#d.events.publish({ type: 'plan.message', message })
    return message
  }

  // A message outside any other write: saved, published, and the conversation with it
  async post(conversationId: string, fields: NewPlanMessageFields, links: MessageLinks & { unread: boolean }): Promise<PlanMessage> {
    const { unread, ...rest } = links
    const message = this.messageSaved(await this.#d.db.transaction(async (tx) => {
      const row = await insertMessage(tx, conversationId, fields, rest)
      if (unread) await touchConversation(tx, conversationId, { unread })
      return row
    }))
    await this.publish(conversationId)
    return message
  }

  async markRead(conversationId: string): Promise<PlanSession> {
    await this.#d.db.update(conversations).set({ unread: false }).where(eq(conversations.id, conversationId))
    const session = await this.toSession(await findConversation(this.#d.db, conversationId))
    this.#d.events.publish({ type: 'plan.session', session, markedRead: true })
    return session
  }

  // ── closing ────────────────────────────────────────────────────────────

  // Stop the turn before discarding anything, so its tools cannot create more
  // Drafts after the thread closes. Factory discards its proposals and
  // Drafts; an agent may only close a thread that has none (D11/D30).
  async close(conversationId: string, actor: Actor): Promise<PlanSession> {
    const { db } = this.#d
    const conversation = await findConversation(db, conversationId)
    if (conversation.closedAt) return this.toSession(conversation)
    const stopTurns = async () => {
      const live = await db.select({ id: turns.id }).from(turns).where(and(eq(turns.conversationId, conversationId), ne(turns.state, 'ended')))
      for (const turn of live) await this.#d.turns.stop(turn.id, 'The conversation was closed', { human: actor.kind === 'human' })
    }
    // Refused before anything stops
    const allowed = await this.#d.factory().closable(conversationId, actor)
    if (!allowed.ok) throw new ToolError(allowed.error)
    await stopTurns()
    const closing = await this.#d.factory().closing(conversationId, actor)
    if (!closing.ok) throw new ToolError(closing.error)
    const now = this.#d.now()
    await db.update(conversations).set({ closedAt: now, updatedAt: now, unread: false }).where(and(eq(conversations.id, conversationId), isNull(conversations.closedAt)))
    // Catch a turn queued between the first stop and the close; none can be
    // queued after it, since queueing refuses a closed conversation
    await stopTurns()
    return this.publish(conversationId)
  }

  // Approving its plan closes the conversation; a new message reopens it.
  // Factory says so once the approval has committed (D36).
  async planApproved(conversationId: string): Promise<void> {
    const now = this.#d.now()
    const [updated] = await this.#d.db.update(conversations)
      .set({ closedAt: now, updatedAt: now, unread: false })
      .where(and(eq(conversations.id, conversationId), isNull(conversations.closedAt))).returning()
    const row = updated ?? await findConversation(this.#d.db, conversationId).catch(() => null)
    if (row) this.#d.events.publish({ type: 'plan.session', session: await this.toSession(row) })
  }

  // Factory changed its plan (discarded it): the conversation's state follows
  async planChanged(conversationId: string): Promise<void> {
    const row = await findConversation(this.#d.db, conversationId).catch(() => null)
    if (row) this.#d.events.publish({ type: 'plan.session', session: await this.toSession(row) })
  }

  // Recovery triage, for Factory's Inbox: each conversation's state and its
  // first turn while live (later turns answer the human)
  async triage(conversationIds: string[]): Promise<TriageState[]> {
    if (conversationIds.length === 0) return []
    const rows = await this.#d.db.select({ id: conversations.id, createdAt: conversations.createdAt, closedAt: conversations.closedAt }).from(conversations).where(inArray(conversations.id, conversationIds))
    const live = new Map((await liveTurns(this.#d.db, conversationIds)).filter(t => t.first).map(t => [t.conversationId, t]))
    return rows.map((session) => {
      const turn = live.get(session.id)
      return { id: session.id, createdAt: session.createdAt.toISOString(), closed: session.closedAt !== null, triage: turn ? { placed: turn.placed } : null }
    })
  }

  // ── starting ───────────────────────────────────────────────────────────

  // A turn needs a runner taking the agent's work, and the agent not paused
  async assertTurnPossible(runtime?: AgentRuntime): Promise<void> {
    if (!this.#d.turns.reachable()) throw new ApiFailure(503, { code: 'runner_offline' })
    if (runtime && !this.#d.turns.reachable(runtime)) {
      throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['runtime'], message: `No runner has the ${AGENT_RUNTIMES[runtime]} CLI signed in, so the ${runtime} runtime can’t be used` }] })
    }
    if (agentHeld(await ensureAgent(this.#d.db), this.#d.now())) throw new ApiFailure(409, { code: 'conflict', constraint: 'pm_paused' })
  }

  // design/plan.md: the project and runtime are locked once the conversation has messages
  async start(projectId: string | null, input: StartInput, actor: Actor): Promise<PlanSessionDetail> {
    const { db } = this.#d
    // A retry returns the original thread without interpreting a new message
    if (input.id) {
      const [existing] = await db.select().from(conversations).where(eq(conversations.id, input.id))
      if (existing) return this.#retryStart(existing, projectId)
    }
    const project = await this.#project(projectId)
    if (projectId && !project) throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['projectId'], message: 'Unknown project' }] })
    const runtime = input.runtime ?? (await ensureAgent(db)).runtime as AgentRuntime
    const sender = input.parentSessionId ? await findConversation(db, input.parentSessionId) : null
    const model = sender ? (sender.runtime === runtime ? sender.model : null) : input.model ?? null
    validateModel(runtime, model)
    await this.assertTurnPossible(runtime)
    const attached = await this.#attached(project, input.taskRef)
    const text = input.text || `Refine ${attached}`
    const fallback = input.title ?? titleFrom(input.text || `Refine ${input.taskRef}`)
    const created = await db.transaction(async (tx) => {
      const [conversation] = await tx.insert(conversations).values({ ...(input.id ? { id: input.id } : {}), projectId, title: fallback, parentSessionId: sender?.id ?? null, runtime, model, createdBy: actor })
        .onConflictDoNothing({ target: conversations.id }).returning()
      if (!conversation) return null
      const message = await insertMessage(tx, conversation.id, { role: sender ? 'thread' : 'human', kind: 'message', text }, { senderSessionId: sender?.id ?? null, senderTitle: sender?.title ?? null })
      return { conversation, message }
    })
    if (!created) return this.#retryStart(await findConversation(db, input.id!), projectId)
    const { conversation, message } = created
    const detail = await this.get(conversation.id)
    const session: PlanSession = {
      id: detail.id, parentSessionId: detail.parentSessionId ?? null, projectId: detail.projectId, title: detail.title,
      runtime: detail.runtime, model: detail.model, preview: detail.preview, unread: detail.unread, closed: detail.closed,
      status: detail.status, activeRunId: detail.activeRunId, createdAt: detail.createdAt, updatedAt: detail.updatedAt
    }
    this.#d.events.publish({ type: 'plan.session', session })
    this.messageSaved(message)
    this.#pendingTurns.add(conversation.id)
    // Leave the response independent of runner work, including synchronous
    // failures. The durable message remains the turn's record.
    setImmediate(() => {
      void this.#queueInitialTurn(conversation, project, sender ? threadText(sender, text) : text, attached, message.id)
        .catch(error => console.error(`Recording a failed turn for ${conversation.id} failed`, error))
        .finally(() => this.#pendingTurns.delete(conversation.id))
      if (!input.title) void this.#generateTitle(conversation.id, fallback, runtime, { text, attachedTask: attached })
    })
    return detail
  }

  // A conversation another app starts (D36): Factory's recovery triage and a
  // design's build. Its id is the app's, so asking again starts nothing new.
  // Its first turn waits as `queued` if no runner can take it now.
  async startFor(input: { id: string, projectId: string, title: string, text: string, taskRef?: string | undefined, createdBy: Actor, shown?: boolean | undefined }): Promise<{ id: string, created: boolean }> {
    const { db } = this.#d
    const project = await this.#project(input.projectId)
    if (!project) throw notFound()
    const agent = await ensureAgent(db)
    const created = await db.transaction(async (tx) => {
      const [conversation] = await tx.insert(conversations).values({ id: input.id, projectId: project.id, title: input.title, runtime: agent.runtime, createdBy: input.createdBy })
        .onConflictDoNothing({ target: conversations.id }).returning()
      if (!conversation) return null
      const message = input.shown === false ? null : await insertMessage(tx, conversation.id, { role: 'human', kind: 'message', text: input.text })
      return { conversation, message }
    })
    if (!created) return { id: input.id, created: false }
    if (created.message) this.messageSaved(created.message)
    else await this.publish(created.conversation.id)
    const attached = input.taskRef ? await this.#attached(project, input.taskRef).catch(() => input.taskRef!) : null
    await this.#queueInitialTurn(created.conversation, project, input.text, attached, created.message?.id ?? null)
    return { id: input.id, created: true }
  }

  async #retryStart(conversation: ConversationRow, projectId: string | null): Promise<PlanSessionDetail> {
    if (conversation.projectId !== projectId) throw new ApiFailure(409, { code: 'conflict', constraint: 'plan_session_project' })
    return this.get(conversation.id)
  }

  async #queueInitialTurn(conversation: ConversationRow, project: ProjectRow | null, text: string, attached: string | null, messageId: string | null): Promise<void> {
    try {
      await this.#turn(conversation, project, { text, attributed: text, attached, fresh: true, messageId })
    } catch (error) {
      const current = await findConversation(this.#d.db, conversation.id).catch(() => null)
      if (!current || current.closedAt) return
      await this.post(conversation.id, { role: 'pm', kind: 'error', text: `Could not queue the turn: ${errorText(error)}` }, { unread: true })
    }
  }

  // Replaces the fallback title with one from the agent (COR-40), as a job
  // that holds no slot. On any failure the fallback stays. A title that's no
  // longer the fallback was changed by someone else and is kept.
  async #generateTitle(conversationId: string, fallback: string, runtime: string, input: { text: string, attachedTask: string | null }): Promise<void> {
    try {
      const answer = await this.#d.turns.ask(sessionTitlePrompt(input), runtime)
      const title = cleanSessionTitle(answer)
      if (!title) throw new Error(`Unusable title "${answer}"`)
      const [updated] = await this.#d.db.update(conversations).set({ title })
        .where(and(eq(conversations.id, conversationId), eq(conversations.title, fallback))).returning()
      if (updated) await this.publish(conversationId)
    } catch (error) {
      console.error(`Generating a title for conversation ${conversationId} failed; keeping "${fallback}"`, error instanceof Error ? error.message : error)
    }
  }

  // A conversation's runtime can only change while it has no messages, since
  // an agent session ID only resumes on the vendor that made it (D18)
  async configure(conversationId: string, input: Pick<StartInput, 'runtime' | 'model'>): Promise<PlanSession> {
    const { db } = this.#d
    await db.transaction(async (tx) => {
      const [conversation] = await tx.select().from(conversations).where(eq(conversations.id, conversationId)).for('update')
      if (!conversation) throw notFound()
      const runtime = input.runtime ?? conversation.runtime as AgentRuntime
      let model = conversation.model
      if (conversation.runtime !== runtime) {
        const [message] = await tx.select({ id: messages.id }).from(messages).where(eq(messages.sessionId, conversationId)).limit(1)
        if (message || conversation.agentSessionId) throw new ApiFailure(409, { code: 'conflict', constraint: 'plan_session_runtime_locked' })
        if (!CHAT_MODELS[runtime].some(item => item.id === model)) model = null
      }
      if (input.model !== undefined) model = input.model
      validateModel(runtime, model)
      if (conversation.runtime === runtime && conversation.model === model) return
      await tx.update(conversations).set({ runtime, model, updatedAt: this.#d.now() }).where(eq(conversations.id, conversationId))
    })
    return this.publish(conversationId)
  }

  // ── messages and turns ─────────────────────────────────────────────────

  // A human message starts one turn (D9)
  async message(conversationId: string, input: { text: string, taskRef?: string | undefined, senderSessionId?: string }, actor: Actor): Promise<PlanMessage> {
    const { db } = this.#d
    const conversation = await findConversation(db, conversationId)
    const project = await this.#project(conversation.projectId)
    if (conversation.projectId && !project) throw notFound()
    await this.assertTurnPossible(conversation.runtime as AgentRuntime)
    // One turn at a time per conversation; others aren't held back (D9, D13)
    if (await this.#d.turns.live(conversationId) || this.#pendingTurns.has(conversationId)) throw new ApiFailure(409, { code: 'conflict', constraint: 'pm_turn_in_progress' })

    const attached = await this.#attached(project, input.taskRef)
    const [previousInput] = await db.select({ createdAt: messages.createdAt }).from(messages)
      .where(and(eq(messages.sessionId, conversationId), inArray(messages.role, ['human', 'thread']), eq(messages.kind, 'message')))
      .orderBy(desc(messages.createdAt)).limit(1)
    const text = input.text || `Refine ${attached}`
    const pending = (await conversationState(db, conversation)).attention
    const sender = input.senderSessionId ? await findConversation(db, input.senderSessionId) : null
    const now = this.#d.now()
    const message = await db.transaction(async (tx) => {
      const [current] = await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).for('update')
      if (!current) throw notFound()
      const [active] = await tx.select({ id: turns.id }).from(turns).where(and(eq(turns.conversationId, conversationId), ne(turns.state, 'ended'))).limit(1)
      if (active) throw new ApiFailure(409, { code: 'conflict', constraint: 'pm_turn_in_progress' })
      const saved = await insertMessage(tx, conversationId, { role: sender ? 'thread' : 'human', kind: 'message', text }, { senderSessionId: sender?.id ?? null, senderTitle: sender?.title ?? null })
      // A new message reopens a conversation closed by approving its plan
      await tx.update(conversations).set({ updatedAt: now, unread: false, closedAt: null }).where(eq(conversations.id, conversationId))
      return saved
    })
    this.messageSaved(message)
    // A human's answer may release a stopped task in Factory (D11)
    if (actor.kind === 'human') {
      await this.#d.factory().answered(conversationId, !conversation.closedAt && pending.status === 'question' ? pending.question.id : null, text, actor)
        .catch(error => console.error(`Telling Factory about an answer in ${conversationId} failed`, error))
    }

    // Warm agent sessions do not replay database history. Include the saved
    // confirmation ledger (capped to recent entries), plus notices since the preceding input.
    // The current input is already saved, so notices racing this query remain
    // after its timestamp and are delivered with the next turn.
    const results = (await db.select().from(messages)
      .where(and(eq(messages.sessionId, conversationId), or(
        eq(messages.kind, 'action_result'),
        and(eq(messages.kind, 'notification'), lte(messages.createdAt, message.createdAt), previousInput ? gt(messages.createdAt, previousInput.createdAt) : undefined)
      )))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(50)).reverse()
    const attributedText = sender ? threadText(sender, text) : text
    const turnText = results.length ? `${attributedText}\n\nRecorded tool results and thread notifications:\n${results.map(r => r.role === 'thread' ? threadText({ id: r.senderSessionId ?? 'removed', title: r.senderTitle ?? 'Removed thread' }, r.text) : r.text).join('\n')}` : attributedText
    await this.#turn(conversation, project, { text: turnText, attributed: attributedText, attached, fresh: conversation.agentSessionId === null, messageId: message.id })
    return toMessage(message)
  }

  // A turn for the message `text`. A lost agent session is reseeded with the
  // conversation so far and the message as sent (`attributed`), without the
  // notices a warm session gets.
  async #turn(conversation: ConversationRow, project: ProjectRow | null, turn: { text: string, attributed: string, attached: string | null, fresh: boolean, messageId: string | null }): Promise<void> {
    const { db } = this.#d
    const about = { attachedTask: turn.attached, projectName: project?.name ?? null, prefix: project?.prefix ?? null }
    const prompt = pmPrompt({ ...about, text: turn.text, fresh: turn.fresh })
    const history = (await this.#history(conversation.id)).filter(m => m.id !== turn.messageId)
    const fallbackPrompt = pmFallbackPrompt({ ...about, text: turn.attributed, history })
    const queued = await db.transaction(async (tx) => {
      // A delayed first turn must not start after close: queueing and closing
      // both take the conversation's lock
      const [current] = await tx.select({ closedAt: conversations.closedAt, runtime: conversations.runtime, model: conversations.model }).from(conversations).where(eq(conversations.id, conversation.id)).for('update')
      if (!current) throw notFound()
      if (current.closedAt) throw new ApiFailure(409, { code: 'conflict', constraint: 'plan_session_closed' })
      const [active] = await tx.select({ id: turns.id }).from(turns).where(and(eq(turns.conversationId, conversation.id), ne(turns.state, 'ended'))).limit(1)
      if (active) throw new ApiFailure(409, { code: 'conflict', constraint: 'pm_turn_in_progress' })
      return this.#d.turns.queueIn(tx, conversation.id, { runtime: current.runtime, model: current.model, prompt, fallbackPrompt })
    })
    await this.publish(conversation.id, queued.id)
    await this.#d.turns.dispatch()
  }

  async onStarted(turn: TurnRow, agentSessionId: string | null): Promise<void> {
    if (agentSessionId) await this.#d.db.update(conversations).set({ agentSessionId }).where(eq(conversations.id, turn.conversationId))
    await this.publish(turn.conversationId)
  }

  // The agent's reply is what it said last; it's saved from the transcript
  // so the database, not the CLI's session, is the record (D9). A turn a
  // person stopped says nothing more, but its parent hears it stopped.
  async onEnded(turn: TurnRow, outcome: TurnOutcome): Promise<void> {
    const { db } = this.#d
    const conversationId = turn.conversationId
    if (outcome.stopped) await this.notifyParent(conversationId, turn.id, true)
    if (outcome.human) {
      await this.publish(conversationId, null)
      return
    }
    const reply = outcome.reply?.trim()
    if (reply) {
      // A replayed agent.ended may bring what's already saved
      const [saved] = await db.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.runId, turn.id), eq(messages.kind, 'message'), eq(messages.text, reply))).limit(1)
      if (!saved) this.messageSaved(await insertMessage(db, conversationId, { role: 'pm', kind: 'message', text: reply }, { runId: turn.id }))
    } else if (outcome.error) {
      this.messageSaved(await insertMessage(db, conversationId, { role: 'pm', kind: 'error', text: outcome.error }, { runId: turn.id }))
    }
    // Every finished turn (reply, question or plan) waits for the human to read it
    await touchConversation(db, conversationId, { unread: true })
    await this.publish(conversationId, null)
    if (!outcome.stopped) await this.notifyParent(conversationId, turn.id, false, Boolean(outcome.error) && !reply)
  }

  // A child thread's turn ended: its parent hears, once per turn, without
  // starting a turn of its own (D30)
  async notifyParent(conversationId: string, turnId: string, stopped = false, error = false): Promise<void> {
    const { db } = this.#d
    const child = await findConversation(db, conversationId).catch(() => null)
    if (!child?.parentSessionId) return
    const parentId = child.parentSessionId
    const notification = await db.transaction(async (tx) => {
      const [parent] = await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, parentId))
      if (!parent) return null
      await tx.select({ id: turns.id }).from(turns).where(eq(turns.id, turnId)).for('update')
      const [existing] = await tx.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.sessionId, parentId), eq(messages.runId, turnId), eq(messages.kind, 'notification'))).limit(1)
      if (existing) return null
      const message = await insertMessage(tx, parentId, {
        role: 'thread', kind: 'notification',
        text: `Thread “${child.title}” ${stopped ? 'was stopped' : `finished its turn${error ? ' with an error' : ''}`}.`
      }, { runId: turnId, senderSessionId: child.id, senderTitle: child.title })
      // Child activity isn't a new reply waiting for the human (D11)
      await touchConversation(tx, parentId, { unread: false })
      return message
    })
    if (notification) {
      this.messageSaved(notification)
      await this.publish(parentId)
    }
  }

  // ── reads of Factory's data the prompts name (one database, D35) ───────

  async #project(projectId: string | null): Promise<ProjectRow | null> {
    if (!projectId) return null
    const [project] = await this.#d.db.select().from(projects).where(eq(projects.id, projectId))
    return project ?? null
  }

  // The task a message is about, as the prompt names it
  async #attached(project: ProjectRow | null, ref: string | undefined): Promise<string | null> {
    if (!ref) return null
    if (!project) throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['taskRef'], message: 'Choose a project to attach a task' }] })
    const parsed = parseTaskRef(ref)
    const [task] = parsed && parsed.prefix.toUpperCase() === project.prefix.toUpperCase()
      ? await this.#d.db.select({ number: tasks.number, title: tasks.title }).from(tasks)
          .where(and(eq(tasks.projectId, project.id), eq(tasks.number, parsed.number), isNull(tasks.deletedAt)))
      : []
    if (!task) throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['taskRef'], message: `No task ${ref} in this project` }] })
    return `${taskRef(project.prefix, task.number)} ${task.title}`
  }

  // The conversation so far, for reseeding a lost session (D9)
  #history(conversationId: string): Promise<(PmHistoryMessage & { id: string })[]> {
    return this.#d.db.select().from(messages).where(eq(messages.sessionId, conversationId)).orderBy(asc(messages.createdAt), asc(messages.id))
  }
}

function titleFrom(text: string): string {
  const line = text.split('\n')[0]!.trim()
  return clip(line, TITLE_MAX_LENGTH) || 'New session'
}

export function threadText(sender: { id: string, title: string }, text: string): string {
  return `Message from PM thread “${sender.title}” (${sender.id}), not from the human:\n${text}`
}
