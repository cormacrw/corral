import type { ServerEvent } from '@corral/contracts'

// What Reins tells the web app live: a conversation changed, a message was
// saved, a turn's transcript grew (its turn id stands in for the run id, so
// the web's transcript cache works as for Factory's runs)
export type ReinsEvent = Extract<ServerEvent, { type: 'plan.session' | 'plan.message' | 'run.events' }>

const REINS_EVENT_TYPES: readonly string[] = ['plan.session', 'plan.message', 'run.events'] satisfies ReinsEvent['type'][]

export function isReinsEvent(event: ServerEvent): event is ReinsEvent {
  return REINS_EVENT_TYPES.includes(event.type)
}

type Listener = (event: ServerEvent) => void

// Where Reins publishes. Embedded in Factory's server it's Factory's bus, so
// GET /api/events carries Reins' events too; standalone, its own, behind GET
// /api/reins/events.
export interface ReinsEvents {
  publish(event: ServerEvent): void
  subscribe(listener: Listener): () => void
}

export class ReinsEventBus implements ReinsEvents {
  #listeners = new Set<Listener>()

  publish(event: ServerEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error(`Reins event listener failed on ${event.type}`, error)
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
}
