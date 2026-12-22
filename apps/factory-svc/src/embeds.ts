import type { AppToolbox } from '@corral/app-tools'
import type { RunEvent } from '@corral/contracts'
import type { DesignLink, FactoryDesignersLink, FactoryLink, ReinsLink } from '@corral/contracts/app-links'
import type { Actor } from '@corral/core'
import type { Database } from '@corral/db'
import type { McpTokens } from '@corral/mcp-tokens'
import type { EmbeddedApp, StableAccess } from '@corral/stable/embed'
import type { BlobStore } from './blob-store.ts'
import type { EventBus } from './events.ts'

// Other services in Factory's process (D34, D36, D38): only apps/demo-svc and
// the tests put them here. Factory never imports a service; whoever composes
// them passes each one's embed function. Without one, Factory reaches the
// service over HTTP (CORRAL_REINS_URL), or does without it (Library, /mcp).

export interface EmbeddedReins extends EmbeddedApp {
  link: ReinsLink
  // A turn's events, while the web still asks Factory for them (D36)
  turnEvents(turnId: string): Promise<RunEvent[] | null>
  // Resolves once Reins has handled this runner message for a turn: the
  // tests' and the demo's fake runners wait on it
  turnHandled(turnId: string, type: 'agent.started' | 'agent.events' | 'agent.ended'): Promise<void>
}

export interface EmbeddedGateway {
  handle(request: Request): Promise<Response>
  close(): Promise<void>
}

export interface Embeds {
  reins?: (context: {
    db: Database
    events: EventBus
    actor: Actor
    toolbox: AppToolbox
    stable: StableAccess
    factory: FactoryLink
    appToken: string | undefined
    warmSeconds: number | undefined
    now: (() => Date) | undefined
  }) => EmbeddedReins
  // Adds its tools to the toolbox, so runs and Juno read it (D38)
  library?: (context: {
    db: Database
    toolbox: AppToolbox
    stable: StableAccess
    syncMinutes: number
    now: (() => Date) | undefined
  }) => EmbeddedApp
  // Each project's component catalog (D41), with its bundles in Factory's blob store
  design?: (context: {
    db: Database
    blobs: BlobStore
    stable: StableAccess
    // Designer agents and their Factory runs, for session turns' concurrency
    factory: FactoryDesignersLink
    // Where a sent version opens its Plan session, as the human
    reins: Pick<ReinsLink, 'startFor'>
    owner: Actor
    now: (() => Date) | undefined
  }) => EmbeddedApp & { link?: DesignLink }
  // /mcp on Factory's listener (D37)
  gateway?: (context: { toolbox: AppToolbox, auth: McpTokens }) => EmbeddedGateway
}
