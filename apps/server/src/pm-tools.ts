import { askQuestionInput, isGatedTool, isPmTool, isProjectScopedTool, listTasksInput, parsePmToolInput, PM_TOOL_NAMES, proposedPlanInput, toolDefinitions, type PmTool, type PmToolInput, type ProjectScopedPmTool, type ToolDefinition } from '@corral/contracts'
import type { AppToolbox } from '@corral/app-tools'
import { clip, parseTaskRef, type Actor } from '@corral/core'
import { schema, type Database, type ProjectRow } from '@corral/db'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { readEvidenceInput } from './agent-files.ts'
import { appendAudit, auditEvent } from './audit.ts'
import { ApiFailure, failureReason, fromDatabaseError } from './errors.ts'
import { taskAndProjectByRef } from './task-rows.ts'
import { ToolError } from './tool-error.ts'

// The PM's tools (D30): one handler per tool, with its schema, confirm and
// gate policy and project scoping from its definition in contracts.
// PmToolRunner is the one implementation of their calls; PmTools serves it to
// Factory's own PM runs and their cards, and factory-tools.ts publishes it as
// Factory's app tools for any app's agent (D36).

const { planSessions, projects } = schema

const ERROR_SUMMARY_MAX = 300

// What a confirm card proposes, bound to its target: a confirmation can't
// move to another one
export interface PreparedPmAction {
  input: Record<string, unknown>
  summary: string
  targetId: string | null
  taskId: string | null
  projectId: string | null
  // Another app's own binding for its card, handed back on Confirm
  appPrepared?: unknown
}

// The conversation a call is made in
export interface PmConversation {
  id: string
  projectId: string | null
}

// Where a call comes from: its conversation, and the PM run making it when
// it's Factory's own PM. Another app's agent has no Factory run.
export interface PmCallSite {
  conversation: PmConversation
  runId: string | null
}

// The input as the server reads it, where it takes more than the PM is
// offered: older runners' names, and a file's contents in place of its path
const READERS = {
  list_tasks: (input: unknown) => refused(listTasksInput.extend({ project: z.string().optional() }), input, error => `The tasks were not listed: ${z.prettifyError(error)}`),
  ask_question: (input: unknown) => refused(askQuestionInput, input, error => `The question was not asked: ${z.prettifyError(error)}`),
  propose_plan: (input: unknown) => refused(proposedPlanInput.extend({ project: z.string().optional() }), input, error => `The plan was not saved: ${z.prettifyError(error)}`),
  attach_evidence: readEvidenceInput
}

// A scoped tool's `project`, read ahead of the rest so a global session
// asks for it first
const scopedProject = z.object({ project: z.string().trim().min(1).optional() })

function refused<T extends z.ZodType>(schema: T, input: unknown, message: (error: z.ZodError) => string): z.output<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new ToolError(message(parsed.error))
  return parsed.data
}

type ReadInput<T extends PmTool> = T extends keyof typeof READERS ? ReturnType<typeof READERS[T]> : PmToolInput<T>
// The project a scoped tool names is resolved into the call's `project`
type PmToolCallInput<T extends PmTool> = T extends ProjectScopedPmTool ? Omit<ReadInput<T>, 'project'> : ReadInput<T>

export interface PmToolCall<T extends PmTool> extends PmCallSite {
  input: PmToolCallInput<T>
  // A project-scoped tool acts in its `project` input or the conversation's
  project: T extends ProjectScopedPmTool ? ProjectRow : null
  actor: Actor
}

// The PM run behind a call, for the tools that only Factory's own PM has
export function pmRun(call: PmCallSite): string {
  if (!call.runId) throw new ToolError('This tool only works in a Plan turn')
  return call.runId
}

interface PmToolResult {
  result: unknown
  // What the call did, in the words Activity shows. Audited tools only.
  summary?: string
  projectId?: string | null
  // The task it acted on, so Activity can link to it
  target?: { taskId: string, taskRef: string }
}

interface PmToolHandler<T extends PmTool> {
  // Each call that acts straight away is audited (pm.tool_called) and shows
  // in Activity; this is what it was trying to do, for a failed one
  goal?: string
  run?(call: PmToolCall<T>): Promise<PmToolResult>
  // A confirm card: what it proposes, and what Confirm does
  prepare?(call: PmToolCall<T>): Promise<PreparedPmAction>
  execute?(call: PmToolCall<T>, prepared: PreparedPmAction): Promise<unknown>
  // A gated tool: the card for what this call lowers, or null when it lowers
  // nothing. The card keeps the call's input as the PM sent it.
  lowers?(call: PmToolCall<T>): Promise<Omit<PreparedPmAction, 'input'> | null>
}

export type PmToolHandlers = { [T in PmTool]: PmToolHandler<T> }

// A task in any project by its ref, for the tools that span projects
export async function taskByAnyRef(db: Database, ref: string) {
  if (!parseTaskRef(ref)) throw new ToolError(`${ref} isn't a task ref; refs look like COR-12`)
  const found = await taskAndProjectByRef(db, ref)
  if (!found) throw new ToolError(`Task ${ref} doesn't exist`)
  return found
}

// A failure in words the PM can act on; the API's codes alone say little
function toolFailure(error: unknown): Error {
  const failure = error instanceof ApiFailure ? error : fromDatabaseError(error)
  if (failure) return new Error(`Corral refused this: ${JSON.stringify(failure.body)}`)
  return error instanceof Error ? error : new Error(String(error))
}

// How much of a free-text field a PM listing or card summary shows
export const LIST_TEXT_MAX = 300

export function confirmPolicy(tool: PmTool): NonNullable<ToolDefinition['confirmRequired']> {
  return (toolDefinitions[tool] as ToolDefinition).confirmRequired ?? false
}

function confirms(tool: PmTool, input: unknown): boolean {
  const policy = confirmPolicy(tool)
  return typeof policy === 'function' ? policy(input) : policy
}

// A card's summary as one line, as it's shown and compared
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

type AuditOutcome = { ok: boolean, summary: string, error?: string }

// Every PM tool call, wherever it comes from: reading the input and its
// project, the confirm and gate policy, acting, and the audit
export class PmToolRunner {
  #db: Database
  #handlers: PmToolHandlers

  constructor(db: Database, handlers: PmToolHandlers) {
    for (const tool of PM_TOOL_NAMES) {
      const handler: PmToolHandler<PmTool> = handlers[tool]
      const policy = confirmPolicy(tool)
      if (policy !== false && !(handler.prepare && handler.execute)) throw new Error(`${tool} takes a confirm card but has none`)
      if (policy !== true && !handler.run) throw new Error(`${tool} acts directly but has no handler`)
      if (isGatedTool(tool) && !(handler.lowers && handler.execute)) throw new Error(`${tool} is gated but can't tell what it lowers`)
    }
    this.#db = db
    this.#handlers = handlers
  }

  // Whether this call can take a card: a confirm-required one, or any call
  // of a gated tool, which only the current state can settle
  mayTakeCard(tool: PmTool, raw: unknown): boolean {
    return confirms(tool, raw) || isGatedTool(tool)
  }

  // The card this call takes, or null when it acts straight away: a
  // confirm-required call always takes one, a gated one when it lowers a gate.
  // A gated call that fails here is audited, like one that acts.
  async card(site: PmCallSite, tool: PmTool, raw: unknown, actor: Actor): Promise<PreparedPmAction | null> {
    const handler: PmToolHandler<PmTool> = this.#handlers[tool]
    if (confirms(tool, raw)) return handler.prepare!(await this.#read(site, tool, raw, actor))
    if (!handler.lowers) return null
    try {
      return await this.#lowers(handler, await this.#read(site, tool, raw, actor), raw)
    } catch (error) {
      throw await this.#failed(site, tool, raw, actor, error)
    }
  }

  // A call that acts now, audited when its tool is
  async act(site: PmCallSite, tool: PmTool, raw: unknown, actor: Actor): Promise<unknown> {
    const handler: PmToolHandler<PmTool> = this.#handlers[tool]
    try {
      const { result, ...done } = await handler.run!(await this.#read(site, tool, raw, actor))
      if (handler.goal) await this.audit(site, tool, raw, actor, { ok: true, summary: done.summary ?? '' }, done)
      return result
    } catch (error) {
      throw await this.#failed(site, tool, raw, actor, error)
    }
  }

  // A card's action as it stands now, for the human's Confirm to compare
  // with what the card says
  async prepare(site: PmCallSite, tool: PmTool, raw: unknown, actor: Actor): Promise<PreparedPmAction> {
    const handler: PmToolHandler<PmTool> = this.#handlers[tool]
    const call = await this.#read(site, tool, raw, actor)
    if (confirms(tool, raw)) return handler.prepare!(call)
    if (!handler.lowers) throw new ToolError('This tool is no longer available for confirmation')
    const lowered = await this.#lowers(handler, call, raw)
    if (!lowered) throw new ToolError('The target of this action has changed')
    return lowered
  }

  async execute(site: PmCallSite, tool: PmTool, prepared: PreparedPmAction, actor: Actor): Promise<unknown> {
    const handler: PmToolHandler<PmTool> = this.#handlers[tool]
    return handler.execute!(await this.#read(site, tool, prepared.input, actor), prepared)
  }

  async audit(site: PmCallSite, tool: string, raw: unknown, actor: Actor, outcome: AuditOutcome, done: Omit<PmToolResult, 'result'> = {}): Promise<void> {
    const { target } = done
    await appendAudit(this.#db, { projectId: done.projectId === undefined ? site.conversation.projectId : done.projectId, taskId: target?.taskId ?? null, actor },
      auditEvent('pm.tool_called', { sessionId: site.conversation.id, runId: site.runId, tool, input: target ? { ...raw as object, taskRef: target.taskRef } : raw, targetId: target?.taskId ?? null, ...outcome }))
  }

  async #failed(site: PmCallSite, tool: PmTool, raw: unknown, actor: Actor, error: unknown): Promise<unknown> {
    const { goal } = this.#handlers[tool] as PmToolHandler<PmTool>
    if (!goal) return error
    const failure = toolFailure(error)
    await this.audit(site, tool, raw, actor, { ok: false, error: failure.message, summary: `Could not ${goal}: ${clip(failureReason(error), ERROR_SUMMARY_MAX)}` })
    return failure
  }

  async #lowers(handler: PmToolHandler<PmTool>, call: PmToolCall<PmTool>, raw: unknown): Promise<PreparedPmAction | null> {
    const lowered = handler.lowers ? await handler.lowers(call) : null
    return lowered && { ...lowered, input: raw as Record<string, unknown> }
  }

  async #read(site: PmCallSite, tool: PmTool, raw: unknown, actor: Actor): Promise<PmToolCall<PmTool>> {
    const read = (READERS as Partial<Record<PmTool, (input: unknown) => unknown>>)[tool] ?? (input => parsePmToolInput(tool, input))
    if (!isProjectScopedTool(tool)) return { ...site, input: read(raw), project: null, actor } as PmToolCall<PmTool>
    const project = await this.#project(site.conversation, scopedProject.parse(raw ?? {}).project)
    // The project is resolved, so the handler doesn't see the slug
    const input = Object.fromEntries(Object.entries(read(raw) as object).filter(([key]) => key !== 'project'))
    return { ...site, input, project, actor } as PmToolCall<PmTool>
  }

  async #project(conversation: PmConversation, slug: string | undefined): Promise<ProjectRow> {
    if (!slug && !conversation.projectId) throw new ToolError('Provide a project slug in the project argument for this global session.')
    const [project] = await this.#db.select().from(projects).where(slug ? eq(projects.slug, slug) : eq(projects.id, conversation.projectId!))
    if (!project) throw new ToolError(slug ? `Unknown project: ${slug}` : 'The project no longer exists')
    return project
  }
}

interface PmToolsDeps {
  db: Database
  runner: PmToolRunner
  // Posts the card; nothing changes until the human confirms
  propose(sessionId: string, runId: string, tool: string, prepared: PreparedPmAction, actor: Actor): Promise<unknown>
  // Other apps' tools, which the PM can use across Corral (D35)
  toolbox?: AppToolbox
}

// Factory's own PM: every call from a PM run, and from a confirmed card in
// its Plan session
export class PmTools {
  #d: PmToolsDeps

  constructor(deps: PmToolsDeps) {
    this.#d = deps
  }

  // A call from the PM's run. A confirm-required call, or a gated one that
  // lowers a gate, becomes a card; anything else acts now.
  async call(sessionId: string, runId: string, tool: string, raw: unknown, actor: Actor): Promise<unknown> {
    if (!isPmTool(tool)) return this.#callApp(sessionId, runId, tool, raw, actor)
    const site = await this.#site(sessionId, runId)
    const card = await this.#d.runner.card(site, tool, raw, actor)
    if (card) return this.#d.propose(sessionId, runId, tool, card, actor)
    return this.#d.runner.act(site, tool, raw, actor)
  }

  async prepare(sessionId: string, runId: string, tool: string, raw: unknown): Promise<PreparedPmAction> {
    if (!isPmTool(tool)) return this.#prepareApp(sessionId, tool, raw)
    return this.#d.runner.prepare(await this.#site(sessionId, runId), tool, raw, { kind: 'agent', role: 'pm', runId })
  }

  async execute(sessionId: string, runId: string, tool: string, prepared: PreparedPmAction, actor: Actor): Promise<unknown> {
    if (!isPmTool(tool)) return this.#executeApp(sessionId, runId, tool, prepared, actor)
    return this.#d.runner.execute(await this.#site(sessionId, runId), tool, prepared, actor)
  }

  async #site(sessionId: string, runId: string): Promise<PmCallSite> {
    const [session] = await this.#d.db.select({ id: planSessions.id, projectId: planSessions.projectId }).from(planSessions).where(eq(planSessions.id, sessionId))
    if (!session) throw new ToolError('The conversation no longer exists')
    return { conversation: session, runId }
  }

  // ── another app's tool (D35) ───────────────────────────────────────────

  // Whether the PM is offered this tool from another app
  async isAppTool(tool: string): Promise<boolean> {
    return !isPmTool(tool) && !!await this.#d.toolbox?.spec(tool)
  }

  async #appContext(sessionId: string, actor: Actor) {
    const [session] = await this.#d.db.select({ projectId: planSessions.projectId }).from(planSessions).where(eq(planSessions.id, sessionId))
    if (!session) throw new ToolError('The conversation no longer exists')
    return { conversationId: sessionId, projectId: session.projectId, actor }
  }

  async #callApp(sessionId: string, runId: string, tool: string, raw: unknown, actor: Actor): Promise<unknown> {
    const toolbox = this.#d.toolbox
    if (!toolbox || !await toolbox.spec(tool)) throw new ToolError(`No tool named ${tool}`)
    const context = await this.#appContext(sessionId, actor)
    const outcome = await toolbox.call(tool, raw, context)
    if (outcome.ok === 'confirm') {
      return this.#d.propose(sessionId, runId, tool, { input: (raw ?? {}) as Record<string, unknown>, summary: outcome.summary, targetId: null, taskId: null, projectId: context.projectId }, actor)
    }
    const spec = (await toolbox.spec(tool))!
    const site = { conversation: { id: sessionId, projectId: context.projectId }, runId }
    await this.#d.runner.audit(site, tool, raw, actor, outcome.ok ? { ok: true, summary: `Used ${spec.app}'s ${tool}` } : { ok: false, error: outcome.error, summary: `${tool} failed: ${clip(outcome.error, ERROR_SUMMARY_MAX)}` })
    if (!outcome.ok) throw new ToolError(outcome.error)
    return outcome.result
  }

  // A card for another app's tool, as the app describes it now. Its own
  // binding comes back with it, for Confirm to hand on.
  async #prepareApp(sessionId: string, tool: string, raw: unknown): Promise<PreparedPmAction> {
    const toolbox = this.#d.toolbox
    if (!toolbox || !await toolbox.spec(tool)) throw new ToolError('This tool is no longer available for confirmation')
    const context = await this.#appContext(sessionId, { kind: 'agent', role: 'pm' } as Actor)
    const outcome = await toolbox.call(tool, raw, context)
    if (outcome.ok !== 'confirm') throw new ToolError(outcome.ok ? 'This tool no longer takes a confirmation' : outcome.error)
    return { input: (raw ?? {}) as Record<string, unknown>, summary: outcome.summary, targetId: null, taskId: null, projectId: context.projectId, appPrepared: outcome.prepared }
  }

  async #executeApp(sessionId: string, runId: string, tool: string, prepared: PreparedPmAction, actor: Actor): Promise<unknown> {
    const toolbox = this.#d.toolbox
    if (!toolbox) throw new ToolError('This tool is no longer available for confirmation')
    const context = await this.#appContext(sessionId, actor)
    const outcome = await toolbox.call(tool, prepared.input, context, true, prepared.appPrepared)
    const site = { conversation: { id: sessionId, projectId: context.projectId }, runId }
    await this.#d.runner.audit(site, tool, prepared.input, actor, outcome.ok === true ? { ok: true, summary: prepared.summary } : { ok: false, error: outcome.ok ? 'Not confirmed' : outcome.error, summary: `Could not ${prepared.summary}` })
    if (outcome.ok !== true) throw new ToolError(outcome.ok ? 'The tool asked for confirmation again' : outcome.error)
    return outcome.result
  }
}
