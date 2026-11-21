import type { WebEndpoint } from '@corral/contracts'

// Factory's own endpoints: the web's in the contracts table, less Reins'.
// Reins' conversations are its own, at /api/reins through its client
// (layers/reins), whatever the table still lists.
export type FactoryEndpoint = Exclude<WebEndpoint, `${string} /reins/${string}`>
