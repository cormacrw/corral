import type { DesignEndpoint as ContractEndpoint, DesignRequest as ContractRequest, DesignResponse as ContractResponse } from '@corral/contracts'

// Design's endpoints under /api/design (apps/design-svc/src/routes.ts), typed
// from the contract. The two wildcard routes serve sandboxed bundle files to
// iframes and never go through the JSON client.
export type DesignEndpoint = Exclude<ContractEndpoint, `${string}/*`>
export type DesignRequest<K extends DesignEndpoint> = ContractRequest<K>
export type DesignResponse<K extends DesignEndpoint> = ContractResponse<K>
