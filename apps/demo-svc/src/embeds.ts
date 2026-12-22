import { embedDesign, type Design } from '@corral/design-svc'
import type { Embeds } from '@corral/factory-svc'
import { embedLibrary } from '@corral/library-svc'
import { embedGateway } from '@corral/mcp-svc'
import { embedReins } from '@corral/reins-svc'

// Reins, Library, Design and the MCP gateway inside Factory's process, which embeds
// Stable itself (D34). The one place services are composed in one process.
// The embedded Design, for the seed (seed.ts)
export const demoDesign: { current: Design | null } = { current: null }

export const demoEmbeds: Embeds = {
  reins: embedReins,
  // The demo runner cannot answer GitHub reads. Still discover the seeded projects.
  library: context => embedLibrary({ ...context, syncMinutes: 0 }),
  // No runner here reads GitHub or takes `design`: the seeded catalogs stay as they are
  design: (context) => {
    // Turns the seed left running keep their leases: no runner here could end them
    const embedded = embedDesign({ ...context, refreshMinutes: 0, turnTimeoutSeconds: 10 * 365 * 24 * 60 * 60 })
    demoDesign.current = embedded.design
    return embedded
  },
  gateway: embedGateway
}
