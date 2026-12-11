import { agentAppMessageSchema } from '@corral/stable-protocol/agent'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { protocolMessageType } from '@corral/stable-protocol/protocol'
import type { AgentRuntime } from '../agent-runtime.ts'
import type { StableRunnerConfig } from '../config.ts'
import type { StableConnection } from '../connection.ts'
import { ToolServer } from '../tool-server.ts'
import { AgentTurns } from './turns.ts'

export interface AgentCapabilityDeps {
  connection: Pick<StableConnection, 'add'>
  config: Pick<StableRunnerConfig, 'dataDir' | 'gitAuthor'>
  runtimes: { get(id: string): AgentRuntime | undefined }
  toolServer?: ToolServer
}

// Agent turns for an app with no runner code of its own (D36, docs/reins.md
// §1): registered once per app that uses them, in apps/runner. The app sends
// agent.start and the rest inside its own envelopes (@corral/stable/agent).
export async function agentCapability(app: string, { connection, config, runtimes, toolServer: shared }: AgentCapabilityDeps): Promise<{ shutdown(): Promise<void> }> {
  const toolServer = shared ?? new ToolServer()
  if (!shared) await toolServer.start()
  // Set before the connection starts, so every callback below has it
  // eslint-disable-next-line prefer-const
  let turns!: AgentTurns
  const channel = connection.add({
    app,
    toolContract: AGENT_CONTRACT,
    activeRuns: () => turns.activeRuns(),
    onWelcome: () => turns.welcomed(),
    onDisconnected: () => turns.connectionLost(),
    onMessage(raw) {
      const parsed = agentAppMessageSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn(`Agent protocol error (${app} → runner, ${protocolMessageType(raw)}): ${parsed.error.message}`)
        return
      }
      turns.handle(parsed.data)
    }
  })
  turns = new AgentTurns(app, { dataDir: config.dataDir, gitAuthor: config.gitAuthor, runtimes, channel, toolServer })
  return {
    async shutdown() {
      await turns.shutdown()
      if (!shared) await toolServer.close()
    }
  }
}
