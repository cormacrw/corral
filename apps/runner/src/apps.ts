import { DESIGN_READS_APP, LIBRARY_APP, REINS_APP } from '@corral/contracts/app-links'
import { startDesign } from './design/index.ts'
import { startFactory, type RunnerConfig } from './factory/index.ts'
import type { ToolServer } from './factory/mcp.ts'
import { agentCapability } from './stable/agent/index.ts'
import type { StableConnection } from './stable/connection.ts'
import type { Runtimes } from './stable/runtimes.ts'

// Every app's code on this runner, which its hello lists (D34). Stable drains
// a runner that lacks the code of an app attached to it, so an app's service
// must not attach before its capability is here (apps.test.ts).
export async function startApps({ connection, config, runtimes, toolServer }: { connection: StableConnection, config: RunnerConfig, runtimes: Runtimes, toolServer: ToolServer }): Promise<{ shutdown(): Promise<void> }[]> {
  const apps = [
    await startFactory(connection, config, runtimes, toolServer),
    // Reins, the agent for all of Corral (docs/reins.md): its turns need no runner code of its own
    await agentCapability(REINS_APP, { connection, config, runtimes, toolServer }),
    // Library, the living documentation store (docs/library.md): its librarian's
    // turns and GitHub reads, with no runner code of its own either
    await agentCapability(LIBRARY_APP, { connection, config, runtimes, toolServer }),
    // Design's GitHub reads (D41): the default branch's head and the catalog declaration
    await agentCapability(DESIGN_READS_APP, { connection, config, runtimes, toolServer })
  ]
  const design = startDesign(connection, config, runtimes)
  if (design) apps.push(design)
  return apps
}
