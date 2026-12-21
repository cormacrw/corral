import type { AppToolbox, AppToolSpec } from '@corral/app-tools'
import { FACTORY_APP, LIBRARY_READ_TOOLSET } from '@corral/contracts'
import type { AgentRole } from '@corral/core'
import { runActor, type RunContext } from './run-context.ts'
import { ToolError } from './errors.ts'

// Other apps' tools for Factory's own runs (D37, docs/mcp.md): each role is
// given toolsets, and a run is offered every tool in them that acts without a
// human, beside its role's own tools. A run has no conversation to show a
// confirm card in, so tools that may need one aren't offered.

type WorkerRole = Exclude<AgentRole, 'pm' | 'librarian'>

// What each role is given: reading the Library (D38)
export const RUN_TOOLSETS: Record<WorkerRole, readonly string[]> = {
  developer: [LIBRARY_READ_TOOLSET],
  designer: [LIBRARY_READ_TOOLSET],
  reviewer: [LIBRARY_READ_TOOLSET]
}

export class RunAppTools {
  #toolbox: Pick<AppToolbox, 'specs' | 'call'>
  #toolsets: Record<WorkerRole, readonly string[]>

  constructor(toolbox: Pick<AppToolbox, 'specs' | 'call'>, toolsets: Record<WorkerRole, readonly string[]> = RUN_TOOLSETS) {
    this.#toolbox = toolbox
    this.#toolsets = toolsets
  }

  // What a run in this role is offered, with its job
  async specsFor(role: AgentRole): Promise<AppToolSpec[]> {
    const toolsets = role === 'pm' || role === 'librarian' ? [] : this.#toolsets[role]
    return (await this.#toolbox.specs()).filter(spec => spec.app !== FACTORY_APP && spec.confirm === 'never' && toolsets.includes(spec.toolset))
  }

  // A call from a run whose lease was just checked: to the owning app, as this run
  async call(ctx: RunContext, tool: string, input: unknown): Promise<unknown> {
    const role = ctx.run.role
    if (!(await this.specsFor(role)).some(spec => spec.name === tool)) throw new ToolError(`${tool} isn't one of a ${role}'s tools`)
    const outcome = await this.#toolbox.call(tool, input, {
      caller: { kind: 'run', app: FACTORY_APP, runId: ctx.run.id, role },
      toolsets: [...(role === 'pm' || role === 'librarian' ? [] : this.#toolsets[role])],
      projectId: ctx.project?.id ?? null,
      conversationId: null,
      actor: runActor(ctx)
    })
    if (outcome.ok === true) return outcome.result
    throw new ToolError(outcome.ok ? `${tool} needs a human to confirm it, which a run can't ask for` : outcome.error)
  }
}
