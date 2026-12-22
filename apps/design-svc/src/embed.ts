import { DESIGN_READS_APP, type DesignLink } from '@corral/contracts/app-links'
import { DESIGN_APP } from '@corral/contracts'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import type { Database } from '@corral/db'
import type { BlobStore } from '@corral/db/blob-store'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { attachToStable, type EmbeddedApp, type StableAccess } from '@corral/stable/embed'
import { Design, type DesignOptions } from './design.ts'
import { designRoutes } from './routes.ts'

export interface DesignEmbedContext extends Pick<DesignOptions, 'refreshMinutes' | 'buildTimeoutSeconds' | 'github' | 'factory' | 'turnTimeoutSeconds' | 'reins' | 'owner' | 'freezeTimeoutSeconds'> {
  db: Database
  // The host's blob store: bundles are kept with its other blobs (D8)
  blobs: BlobStore
  stable: StableAccess
  now?: (() => Date) | undefined
}

export interface EmbeddedDesign extends EmbeddedApp {
  design: Design
  // What Factory reads and tells of session versions (D41)
  link: DesignLink
}

// Design inside another app's process (apps/demo-svc, Factory's tests)
export function embedDesign(context: DesignEmbedContext): EmbeddedDesign {
  const { stable, ...options } = context
  const design = new Design(options)
  const builds = attachToStable(stable, DESIGN_APP, DESIGN_CONTRACT, design)
  const reads = attachToStable(stable, DESIGN_READS_APP, AGENT_CONTRACT, design.reads)
  return {
    design,
    link: design.designLink,
    routes: designRoutes(() => design),
    async init() {
      await design.init()
      builds?.start()
      reads?.start()
    },
    start: () => design.start(),
    stop() {
      design.stop()
      builds?.close()
      reads?.close()
    }
  }
}
