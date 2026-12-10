import type { Embeds } from '@corral/factory-svc'
import { embedLibrary } from '@corral/library-svc'
import { embedGateway } from '@corral/mcp-svc'
import { embedReins } from '@corral/reins-svc'

// Reins, Library and the MCP gateway inside Factory's process, which embeds
// Stable itself (D34). The one place services are composed in one process.
export const demoEmbeds: Embeds = {
  reins: embedReins,
  library: embedLibrary,
  gateway: embedGateway
}
