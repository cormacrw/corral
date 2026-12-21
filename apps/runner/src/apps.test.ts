import { FACTORY_APP } from '@corral/contracts'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { LIBRARY_APP, REINS_APP } from '@corral/contracts/app-links'
import { loadConfig as loadDesignConfig, stableApps as designApps } from '@corral/design-svc'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { toolContractReason } from '@corral/stable-protocol/protocol'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { startApps } from './apps.ts'
import { loadConfig } from './factory/index.ts'
import { ToolServer } from './factory/mcp.ts'
import type { Capability, StableConnection } from './stable/connection.ts'
import { createRuntimes } from './stable/runtimes.ts'

let dataDir: string | undefined
afterEach(async () => {
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

// What this runner's hello lists: each capability startApps registers
async function helloApps(): Promise<Record<string, string>> {
  dataDir = await mkdtemp(join(tmpdir(), 'corral-runner-apps-'))
  const config = loadConfig({ CORRAL_RUNNER_DATA_DIR: dataDir, CORRAL_STABLE_URL: 'http://127.0.0.1:1' })
  const registered: Capability[] = []
  const connection = {
    add: (capability: Capability) => {
      registered.push(capability)
      return { connected: false, send: () => false, refreshUpdateStatus: () => {} }
    },
    reportRuntimes: () => {}
  } as unknown as StableConnection
  const apps = await startApps({ connection, config, runtimes: createRuntimes(config), toolServer: new ToolServer() })
  await Promise.all(apps.map(app => app.shutdown()))
  return Object.fromEntries(registered.map(c => [c.app, c.toolContract]))
}

// Stable drains a runner, for every app's work, when an attached app's code is
// missing from its hello or differs (hub.ts). So a service may only attach as
// an app this runner has the code for.
it('has the code of every app a standalone service attaches to Stable as', async () => {
  const hello = await helloApps()
  const design = loadDesignConfig({ CORRAL_DATABASE_URL: 'postgres://unused', CORRAL_STABLE_URL: 'http://unused', CORRAL_STABLE_APP_TOKEN: 'unused' })
  const attached = [
    { app: FACTORY_APP, toolContract: AGENT_TOOL_CONTRACT },
    { app: REINS_APP, toolContract: AGENT_CONTRACT },
    { app: LIBRARY_APP, toolContract: AGENT_CONTRACT },
    // Design as it starts by default: its reads, and its builds once they are on
    ...designApps(design)
  ]
  expect(designApps(design).length).toBeGreaterThan(0)
  for (const { app, toolContract } of attached) expect(toolContractReason(hello[app], toolContract), app).toBeNull()
})
