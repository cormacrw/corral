import { FACTORY_APP, protocolMessageType, serverMessageSchema } from '@corral/contracts'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import type { StableConnection } from '../stable/connection.ts'
import type { Runtimes } from '../stable/runtimes.ts'
import { errorText } from '../stable/util.ts'
import type { RunnerConfig } from './config.ts'
import { runSetupJob } from './jobs.ts'
import { ToolServer } from './mcp.ts'
import { RunManager } from './run-manager.ts'

// Factory's code on a Stable runner (D34): its agent runs, their per-run MCP
// tools and its setup jobs, reached through Stable's `factory` envelopes
export async function startFactory(connection: StableConnection, config: RunnerConfig, runtimes: Runtimes, sharedTools?: ToolServer): Promise<{ shutdown(): Promise<void> }> {
  const tools = sharedTools ?? new ToolServer()
  if (!sharedTools) await tools.start()
  // Set before the connection starts, so every callback below has it
  // eslint-disable-next-line prefer-const
  let runs!: RunManager
  const channel = connection.add({
    app: FACTORY_APP,
    toolContract: AGENT_TOOL_CONTRACT,
    activeRuns: () => runs.activeRuns(),
    onWelcome: () => runs.welcomed(),
    onDisconnected: () => runs.connectionLost(),
    onMessage(raw) {
      const parsed = serverMessageSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn(`Runner protocol error (server → runner, ${protocolMessageType(raw)}): ${parsed.error.message}`)
        return
      }
      const message = parsed.data
      if (message.type === 'job.request') {
        runSetupJob({ config, runtimes, runs }, message.job).then(
          (result) => {
            if (result.kind === 'detect_clis') connection.reportRuntimes(runtimes.available)
            channel.send({ type: 'job.result', jobId: message.jobId, ok: true, result })
          },
          (error: unknown) => channel.send({ type: 'job.result', jobId: message.jobId, ok: false, error: errorText(error) })
        )
        return
      }
      runs.handle(message)
    }
  })
  runs = new RunManager(config, channel, tools, runtimes.registry)
  return {
    async shutdown() {
      await runs.shutdown()
      if (!sharedTools) await tools.close()
    }
  }
}
