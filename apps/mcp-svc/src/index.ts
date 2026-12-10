import type { AppToolbox } from '@corral/app-tools'
import type { GatewayAuth } from '@corral/mcp-tokens'
import { McpGateway } from './gateway.ts'

// The MCP gateway (D37): agents outside Corral, over Streamable HTTP. main.ts
// runs it on its own; the demo and Factory's tests embed it.
export { McpGateway, type McpGatewayOptions } from './gateway.ts'

// The gateway inside another app's process, serving /mcp on its listener
export function embedGateway(context: { toolbox: AppToolbox, auth: GatewayAuth }): McpGateway {
  return new McpGateway(context)
}
