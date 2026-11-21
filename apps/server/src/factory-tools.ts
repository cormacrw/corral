import { defineTool, type AppTool, type AppToolContext, type ToolCallInfo, type ToolConfirm } from '@corral/app-tools'
import { FACTORY_APP, isGatedTool, PM_TOOL_NAMES, toolDefinition, type PmTool } from '@corral/contracts'
import { AGENT_ROLES, clip, type Actor } from '@corral/core'
import { z } from 'zod'
import { failureReason } from './errors.ts'
import { confirmPolicy, oneLine, type PmCallSite, type PmToolRunner, type PreparedPmAction } from './pm-tools.ts'
import { ToolError } from './tool-error.ts'

// Factory's PM tools as app tools (D36): what any app's agent, Reins' Juno
// to begin with, can do with Factory's board, tasks, plans, runs and
// controls. Served at /api/agent-tools for the shared app token. Each call
// goes through the same PmToolRunner as Factory's own PM, so the policy,
// project scoping and audit are the same; only the conversation comes from
// the call's context instead of a Plan session row and PM run.

export const FACTORY_TOOLS_APP = FACTORY_APP

// The PM tools Factory doesn't publish, and why: they work on the Plan
// conversation itself, which is the agent's app's to own (Reins, D36)
export const CONVERSATION_TOOLS: Partial<Record<PmTool, string>> = {
  ask_question: 'Posts a question into the conversation and waits for the human\'s reply there',
  start_thread: 'Starts a child conversation, with its first turn',
  list_threads: 'Lists the conversations',
  read_thread: 'Reads a conversation\'s messages',
  message_thread: 'Posts into another conversation and starts its turn',
  close_thread: 'Closes a conversation and stops its turn',
  attach_evidence: 'Reads a file from the agent\'s scratch folder on its runner, and without taskRef posts it into the conversation; evidence rows also belong to a Factory run'
}

export const FACTORY_TOOL_NAMES = PM_TOOL_NAMES.filter(tool => !Object.hasOwn(CONVERSATION_TOOLS, tool))

const ERROR_SUMMARY_MAX = 300

// Who a call is from: the agent, or the human confirming its card
const actorInput = z.union([
  z.object({ kind: z.literal('human'), userId: z.string(), viaPm: z.object({ sessionId: z.string(), runId: z.string() }).optional() }),
  z.object({ kind: z.literal('agent'), role: z.enum(AGENT_ROLES), runId: z.string(), sessionId: z.string().optional() }),
  z.object({ kind: z.literal('system'), component: z.enum(['scheduler', 'server']) })
])

// What binds a card to its target. It comes back on Confirm, which only
// goes ahead if the call would still do the same thing to the same target.
interface Binding {
  targetId: string | null
  summary: string
}

const bindingInput = z.object({ targetId: z.string().nullable(), summary: z.string() })

function confirmOf(tool: PmTool): ToolConfirm {
  const policy = confirmPolicy(tool)
  if (policy === true) return 'always'
  return typeof policy === 'function' || isGatedTool(tool) ? 'maybe' : 'never'
}

function siteOf(context: AppToolContext): PmCallSite {
  return { conversation: { id: context.conversationId, projectId: context.projectId }, runId: null }
}

function actorOf(context: AppToolContext): Actor {
  const parsed = actorInput.safeParse(context.actor)
  if (!parsed.success) throw new ToolError(`The call's actor isn't one Factory knows: ${z.prettifyError(parsed.error)}`)
  return parsed.data as Actor
}

function card(prepared: PreparedPmAction) {
  const binding: Binding = { targetId: prepared.targetId, summary: oneLine(prepared.summary) }
  return { summary: binding.summary, prepared: binding }
}

export function factoryTools(runner: PmToolRunner): AppTool[] {
  // The card's action, done once the human confirmed it, if it still
  // proposes the same thing. Audited as the PM's call, in the words of the card.
  const confirmed = async (site: PmCallSite, tool: PmTool, call: ToolCallInfo, actor: Actor): Promise<unknown> => {
    const fresh = await runner.prepare(site, tool, call.raw, actor)
    const binding = bindingInput.safeParse(call.prepared)
    if (!binding.success || binding.data.targetId !== fresh.targetId || binding.data.summary !== oneLine(fresh.summary)) throw new ToolError('The target of this action has changed')
    try {
      const result = await runner.execute(site, tool, fresh, actor)
      await runner.audit(site, tool, call.raw, actor, { ok: true, summary: binding.data.summary }, { projectId: fresh.projectId })
      return result
    } catch (error) {
      const reason = failureReason(error)
      await runner.audit(site, tool, call.raw, actor, { ok: false, error: reason, summary: `Could not ${clip(binding.data.summary, ERROR_SUMMARY_MAX)}` }, { projectId: fresh.projectId })
      throw new ToolError(reason)
    }
  }

  return FACTORY_TOOL_NAMES.map((tool) => {
    const definition = toolDefinition('pm', tool)
    const confirm = confirmOf(tool)
    return defineTool({
      name: tool,
      description: definition.description,
      // The JSON Schema the agent sees; the runner reads the input as sent
      input: z.object(definition.input),
      confirm,
      ...(confirm !== 'never' && {
        card: async (_input, context, call) => {
          const prepared = await runner.card(siteOf(context), tool, call.raw, actorOf(context))
          return prepared && card(prepared)
        }
      }),
      run: async (_input, context, call) => {
        const site = siteOf(context)
        const actor = actorOf(context)
        // A confirmed call of one that never takes a card now (clarify) just acts
        if (call.confirmed && runner.mayTakeCard(tool, call.raw)) return confirmed(site, tool, call, actor)
        return runner.act(site, tool, call.raw, actor)
      }
    })
  })
}
