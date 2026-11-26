import { askQuestionInput, isGatedTool, isProjectScopedTool, listTasksInput, parsePmToolInput, PM_TOOL_NAMES, proposedPlanInput, toolDefinitions, type PmTool, type PmToolInput, type ProjectScopedPmTool, type ToolDefinition } from '@corral/contracts'
import { clip, parseTaskRef, type Actor } from '@corral/core'
import { schema, type Database, type ProjectRow } from '@corral/db'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { parseMediaUpload, readEvidenceInput } from './agent-files.ts'
import { appendAudit, auditEvent } from './audit.ts'
import { ApiFailure, failureReason, fromDatabaseError } from './errors.ts'
import { taskAndProjectByRef } from './task-rows.ts'
import { ToolError } from './tool-error.ts'

// The PM's tools (D30): one handler per tool, with its schema, confirm and
// gate policy and project scoping from its definition in contracts.
// PmToolRunner is the one implementation of their calls, and factory-tools.ts
// publishes it as Factory's app tools for Juno in Reins and any other app's
// agent (D36). The tools that work on the conversation itself are Reins' own.

const { projects, tasks } = schema

// The PM tools that are Reins' and not Factory's, and why: they work on the
// conversation, which is Reins' to own (D36)
export const CONVERSATION_TOOLS = {
  ask_question: 'Posts a question into the conversation and waits for the human\'s reply there',
  start_thread: 'Starts a child conversation, with its first turn',
  list_threads: 'Lists the conversations',
  read_thread: 'Reads a conversation\'s messages',
  message_thread: 'Posts into another conversation and starts its turn',
  close_thread: 'Closes a conversation and stops its turn',
  attach_evidence: 'Reads a file from the agent\'s scratch folder on its runner, and without taskRef posts it into the conversation; evidence rows also belong to a Factory run'
} as const satisfies Partial<Record<PmTool, string>>

export type FactoryPmTool = Exclude<PmTool, keyof typeof CONVERSATION_TOOLS>
export const FACTORY_TOOL_NAMES = PM_TOOL_NAMES.filter((tool): tool is FactoryPmTool => !Object.hasOwn(CONVERSATION_TOOLS, tool))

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

// The conversation a call is made in. An agent outside Corral (D37) calls
// with none: id null, and only Factory's read tools.
export interface PmConversation {
  id: string | null
  projectId: string | null
}

// The conversation of a tool that only works in one
export function inConversation(conversation: PmConversation): PmConversation & { id: string } {
  if (!conversation.id) throw new ToolError('This tool works in a chat')
  return conversation as PmConversation & { id: string }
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
  attach_evidence: readEvidenceInput,
  upload_media: parseMediaUpload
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

export type PmToolHandlers = { [T in FactoryPmTool]: PmToolHandler<T> }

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
    for (const tool of FACTORY_TOOL_NAMES) {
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
    const handler: PmToolHandler<PmTool> = this.#handlers[tool as FactoryPmTool]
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
    const handler: PmToolHandler<PmTool> = this.#handlers[tool as FactoryPmTool]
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
    const handler: PmToolHandler<PmTool> = this.#handlers[tool as FactoryPmTool]
    const call = await this.#read(site, tool, raw, actor)
    if (confirms(tool, raw)) return handler.prepare!(call)
    if (!handler.lowers) throw new ToolError('This tool is no longer available for confirmation')
    const lowered = await this.#lowers(handler, call, raw)
    if (!lowered) throw new ToolError('The target of this action has changed')
    return lowered
  }

  async execute(site: PmCallSite, tool: PmTool, prepared: PreparedPmAction, actor: Actor): Promise<unknown> {
    const handler: PmToolHandler<PmTool> = this.#handlers[tool as FactoryPmTool]
    return handler.execute!(await this.#read(site, tool, prepared.input, actor), prepared)
  }

  async audit(site: PmCallSite, tool: string, raw: unknown, actor: Actor, outcome: AuditOutcome, done: Omit<PmToolResult, 'result'> = {}): Promise<void> {
    const { target } = done
    const named = done.projectId === undefined ? site.conversation.projectId : done.projectId
    // A confirmed delete_project took its project, and the entry can't name it
    const [project] = named ? await this.#db.select({ id: projects.id }).from(projects).where(eq(projects.id, named)) : []
    const [task] = target ? await this.#db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, target.taskId)) : []
    await appendAudit(this.#db, { projectId: project?.id ?? null, taskId: task?.id ?? null, actor },
      auditEvent('pm.tool_called', { sessionId: site.conversation.id, runId: site.runId, tool, input: target ? { ...raw as object, taskRef: target.taskRef } : raw, targetId: target?.taskId ?? null, ...outcome }))
  }

  async #failed(site: PmCallSite, tool: PmTool, raw: unknown, actor: Actor, error: unknown): Promise<unknown> {
    const { goal } = this.#handlers[tool as FactoryPmTool] as PmToolHandler<PmTool>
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
