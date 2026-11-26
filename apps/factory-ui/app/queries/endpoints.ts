import type { WebEndpoint } from '@corral/contracts'

// Factory's own endpoints: the web's in the contracts table, less Reins'.
// Reins' conversations are its own, at /api/reins through its client
// (apps/reins-ui), whatever the table still lists.
export type FactoryEndpoint = Exclude<WebEndpoint, `${string} /reins/${string}`>
