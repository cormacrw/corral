import { defineTool, type AppTool, type AppToolContext, type ToolCallInfo, type ToolConfirm } from '@corral/app-tools'
import { FACTORY_ACT_TOOLSET, FACTORY_APP, FACTORY_READ_TOOLSET, isGatedTool, toolDefinition, type PmTool } from '@corral/contracts'
import { FACTORY_ROLES, clip, type Actor } from '@corral/core'
import { z } from 'zod'
import { failureReason, ToolError } from './errors.ts'
import { confirmPolicy, CONVERSATION_TOOLS, FACTORY_TOOL_NAMES, oneLine, type PmCallSite, type PmToolRunner, type PreparedPmAction } from './pm-tools.ts'

// Factory's PM tools as app tools (D36): what any app's agent, Reins' Juno
// to begin with, can do with Factory's board, tasks, plans, runs and
// controls. Served at /api/agent-tools for the shared app token. Each call
// goes through the same PmToolRunner as Factory's own PM, so the policy,
// project scoping and audit are the same; only the conversation comes from
// the call's context instead of a Plan session row and PM run.

export const FACTORY_TOOLS_APP = FACTORY_APP

export { CONVERSATION_TOOLS, FACTORY_TOOL_NAMES }

const ERROR_SUMMARY_MAX = 300

// Who a call is from: the agent, or the human confirming its card
const actorInput = z.union([
  z.object({ kind: z.literal('human'), userId: z.string(), viaPm: z.object({ sessionId: z.string(), runId: z.string() }).optional() }),
  z.object({ kind: z.literal('agent'), role: z.enum(FACTORY_ROLES), runId: z.string(), sessionId: z.string().optional() }),
  z.object({ kind: z.literal('system'), component: z.enum(['scheduler', 'server']) }),
  z.object({ kind: z.literal('external'), tokenId: z.string(), tokenName: z.string() })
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

export { FACTORY_ACT_TOOLSET, FACTORY_READ_TOOLSET }

function toolsetOf(tool: PmTool, confirm: ToolConfirm): string {
  return confirm === 'never' && /^(list|get)_/.test(tool) ? FACTORY_READ_TOOLSET : FACTORY_ACT_TOOLSET
}

// The turn making the call, or whose card a human confirms, for the audit.
// An agent outside Corral has no conversation, and only reads (D37).
function siteOf(context: AppToolContext, toolset: string): PmCallSite {
  if (context.caller.kind === 'external' && toolset !== FACTORY_READ_TOOLSET) throw new ToolError('Agents outside Corral can only read Factory. Do this from Corral, or ask Juno there.')
  if (!context.conversationId && context.caller.kind !== 'external') throw new ToolError('Factory\'s tools work in a Reins conversation')
  return { conversation: { id: context.conversationId, projectId: context.projectId }, runId: context.caller.kind === 'run' ? context.caller.runId : null }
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
    if (actor.kind !== 'human') throw new ToolError('Only a human can confirm this action')
    const fresh = await runner.prepare(site, tool, call.raw, actor)
    const binding = bindingInput.safeParse(call.prepared)
    if (!binding.success || binding.data.targetId !== fresh.targetId || binding.data.summary !== oneLine(fresh.summary)) throw new ToolError('The target of this action has changed')
    const target = { projectId: fresh.projectId, taskId: fresh.taskId }
    let result: unknown
    try {
      result = await runner.execute(site, tool, fresh, actor)
    } catch (error) {
      const reason = failureReason(error)
      await runner.audit(site, tool, call.raw, actor, { ok: false, error: reason, summary: `Could not ${clip(binding.data.summary, ERROR_SUMMARY_MAX)}` }, target)
      throw new ToolError(reason)
    }
    await runner.audit(site, tool, call.raw, actor, { ok: true, summary: binding.data.summary }, target)
    return result
  }

  return FACTORY_TOOL_NAMES.map((tool) => {
    const definition = toolDefinition('pm', tool)
    const confirm = confirmOf(tool)
    const toolset = toolsetOf(tool, confirm)
    return defineTool({
      name: tool,
      description: definition.description,
      // The JSON Schema the agent sees; the runner reads the input as sent
      input: z.object(definition.input),
      confirm,
      toolset,
      ...(confirm !== 'never' && {
        card: async (_input, context, call) => {
          const prepared = await runner.card(siteOf(context, toolset), tool, call.raw, actorOf(context))
          return prepared && card(prepared)
        }
      }),
      run: async (_input, context, call) => {
        const site = siteOf(context, toolset)
        const actor = actorOf(context)
        // A confirmed call of one that never takes a card now (clarify) just acts
        if (call.confirmed && runner.mayTakeCard(tool, call.raw)) return confirmed(site, tool, call, actor)
        return runner.act(site, tool, call.raw, actor)
      }
    })
  })
}
