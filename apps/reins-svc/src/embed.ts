import type { AppToolbox } from '@corral/app-tools'
import { REINS_APP, type FactoryLink, type ReinsLink } from '@corral/contracts/app-links'
import type { RunEvent } from '@corral/contracts'
import { isUuid, type Actor } from '@corral/core'
import type { Database } from '@corral/db'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { attachToStable, type EmbeddedApp, type StableAccess } from '@corral/stable/embed'
import type { ReinsEvents } from './events.ts'
import { reinsInProcess } from './reins-link.ts'
import { Reins } from './reins.ts'
import { reinsRoutes } from './routes.ts'

export interface ReinsEmbedContext {
  db: Database
  // The host's event stream, which the web listens to
  events: ReinsEvents
  actor: Actor
  // Every app's tools for Juno, the host's included
  toolbox: AppToolbox
  stable: StableAccess
  // Factory, in the same process
  factory: FactoryLink
  // What other apps call Reins' app routes with
  appToken?: string | undefined
  warmSeconds?: number | undefined
  now?: (() => Date) | undefined
}

export interface EmbeddedReins extends EmbeddedApp {
  // What Factory asks of Reins, in this process
  link: ReinsLink
  // A turn's events, while the web still asks Factory for them (D36)
  turnEvents(turnId: string): Promise<RunEvent[] | null>
  turnHandled(turnId: string, type: 'agent.started' | 'agent.events' | 'agent.ended'): Promise<void>
  reins: Reins
}

// Reins inside another app's process (apps/demo-svc, Factory's tests)
export function embedReins(context: ReinsEmbedContext): EmbeddedReins {
  const reins = new Reins({
    db: context.db,
    events: context.events,
    actor: context.actor,
    toolbox: context.toolbox,
    factory: context.factory,
    ...(context.warmSeconds !== undefined && { warmSeconds: context.warmSeconds }),
    ...(context.now && { now: context.now })
  })
  const link = attachToStable(context.stable, REINS_APP, AGENT_CONTRACT, reins.turns)
  return {
    reins,
    link: reinsInProcess(() => reins),
    routes: reinsRoutes(() => reins, { appToken: context.appToken }),
    async init() {
      await reins.init()
      link?.start()
    },
    start: () => reins.start(),
    stop() {
      reins.stop()
      link?.close()
    },
    turnHandled: (turnId, type) => reins.turns.handled(turnId, type),
    async turnEvents(turnId) {
      if (!isUuid(turnId)) return null
      const turn = await reins.turns.find(turnId)
      return turn ? turn.events as RunEvent[] : null
    }
  }
}
