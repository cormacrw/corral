import { defineTool, type AppTool } from '@corral/app-tools'
import { z } from 'zod'
import type { StableHub } from './hub.ts'
import type { RunnerInfo } from '@corral/stable-protocol/status'

// What the Plan agent can do with Stable (D35): see the machines, and ask
// for an update or to forget one, each only once a human confirms
const machine = z.string().trim().min(1).describe('The machine\'s name or id, from stable_list_machines')

function find(hub: StableHub, nameOrId: string): RunnerInfo {
  const runners = hub.status().runners
  const found = runners.find(r => r.id === nameOrId) ?? runners.filter(r => r.name.toLowerCase() === nameOrId.toLowerCase())
  if (!Array.isArray(found)) return found
  if (found.length === 1) return found[0]!
  throw new Error(found.length ? `More than one machine is called ${nameOrId}; use its id` : `No machine called ${nameOrId}`)
}

export function stableTools(hub: StableHub): AppTool[] {
  return [
    defineTool({
      name: 'stable_list_machines',
      description: 'Every machine on the Stable runner network: online or not, its slots and how many are in use across all apps, the roles and agent runtimes it takes, and whether it is behind, draining or updating.',
      input: z.object({}),
      confirm: 'never',
      toolset: 'stable.read',
      run: async () => hub.status().runners.map(r => ({
        id: r.id, name: r.name, online: r.online, slots: r.slots, slotsInUse: r.slotsInUse, roles: r.roles, runtimes: r.runtimes,
        apps: r.apps ?? [], behind: r.behind, draining: r.draining, updateRequested: r.updateRequested, updateState: r.updateState || null,
        problem: r.toolContractReason ?? null, lastHeartbeatAt: r.lastHeartbeatAt
      }))
    }),
    defineTool({
      name: 'stable_update_machine',
      description: 'Drain a machine and ask its host updater to rebuild it at Stable\'s commit. Its runs finish first; it takes no new work meanwhile. Takes a confirm card.',
      input: z.object({ machine }),
      confirm: 'always',
      toolset: 'stable.act',
      summary: input => `Update ${find(hub, input.machine).name}: it finishes its runs, takes no new work, then rebuilds at Stable's commit`,
      run: async (input) => {
        const target = find(hub, input.machine)
        return hub.drain(target.id, true)
      }
    }),
    defineTool({
      name: 'stable_forget_machine',
      description: 'Take an offline machine off the network and revoke its credential; it has to be added again to come back. Takes a confirm card.',
      input: z.object({ machine }),
      confirm: 'always',
      toolset: 'stable.act',
      summary: input => `Forget ${find(hub, input.machine).name}: its credential stops working, and it has to be added again`,
      run: async (input) => {
        const target = find(hub, input.machine)
        hub.forget(target.id)
        return { forgotten: target.name }
      }
    })
  ]
}
