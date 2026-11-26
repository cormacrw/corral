import type { ReinsLink } from '@corral/contracts/app-links'
import type { Reins } from './reins.ts'

// Reins in Factory's process (the demo, tests): the same link, as calls
export function reinsInProcess(reins: () => Reins): ReinsLink {
  return {
    ready: () => reins().conversations.assertTurnPossible(),
    startFor: input => reins().conversations.startFor(input),
    planApproved: id => reins().conversations.planApproved(id),
    planChanged: id => reins().conversations.planChanged(id),
    triage: ids => reins().conversations.triage(ids)
  }
}
