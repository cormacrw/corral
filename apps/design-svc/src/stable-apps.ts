import { DESIGN_APP } from '@corral/contracts'
import { DESIGN_READS_APP } from '@corral/contracts/app-links'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import type { DesignConfig } from './config.ts'

// The apps standalone Design attaches to Stable as, with the runner code each
// needs. Stable drains a runner that lacks an attached app's code, so every
// entry must be in the runner's hello (apps/runner/src/apps.test.ts). Reads
// always; builds only once they are switched on.
export function stableApps(config: Pick<DesignConfig, 'builds'>): { app: string, toolContract: string }[] {
  return [
    { app: DESIGN_READS_APP, toolContract: AGENT_CONTRACT },
    ...(config.builds ? [{ app: DESIGN_APP, toolContract: DESIGN_CONTRACT }] : [])
  ]
}
