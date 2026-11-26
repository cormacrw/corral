import type { AppToolbox, AppToolContext } from '@corral/app-tools'
import { REINS_APP } from '@corral/contracts/app-links'

// Reins' own tools, which work on its conversations
export const REINS_TOOLSET = 'reins.threads'

// A call from one of Juno's turns, or a human confirming its card (D37).
// Juno is given every toolset on offer.
export async function turnContext(toolbox: Pick<AppToolbox, 'toolsets'>, conversation: { id: string, projectId: string | null }, turnId: string, actor: unknown): Promise<AppToolContext> {
  return {
    caller: { kind: 'run', app: REINS_APP, runId: turnId, role: 'pm' },
    toolsets: [REINS_TOOLSET, ...await toolbox.toolsets()],
    projectId: conversation.projectId,
    conversationId: conversation.id,
    actor
  }
}
