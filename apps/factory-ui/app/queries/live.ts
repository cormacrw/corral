import type { QueryClient } from '@tanstack/vue-query'
import type { ServerEvent } from '@corral/contracts'
import { createInvalidationQueue, MAX_WAIT_MS, QUIET_MS } from '#layers/ui/app/lib/query'
import { applyEvent } from './dependencies'
import { subscribeLive, subscribeReconnect } from './stream'

export { createInvalidationQueue, MAX_WAIT_MS, QUIET_MS }

type RunEvents = Extract<ServerEvent, { type: 'run.events' }>

// A live run sends many lines a second, and each write copies the transcript
// and re-renders it. Lines wait for the next frame and go in together. A hidden
// tab has no frames, and nothing to paint, so they go straight in.
export function createLineBuffer(write: (event: RunEvents) => void) {
  const pending = new Map<string, RunEvents>()
  let frame: number | null = null
  function flush(): void {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    const events = [...pending.values()]
    pending.clear()
    for (const event of events) write(event)
  }
  return {
    add: (event: RunEvents) => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        flush()
        return write(event)
      }
      const held = pending.get(event.runId)
      if (held) {
        const heldEnd = held.offset + held.events.length
        const nextEnd = event.offset + event.events.length
        // Ignore duplicates delivered by both Factory and Reins streams
        if (event.offset >= held.offset && nextEnd <= heldEnd) return
        if (event.offset === heldEnd) {
          pending.set(event.runId, { ...held, events: [...held.events, ...event.events] })
        } else {
          flush()
          pending.set(event.runId, event)
        }
      } else {
        pending.set(event.runId, event)
      }
      frame ??= requestAnimationFrame(flush)
    },
    flush
  }
}

// Feeds useLive's stream, real or mock, into the query cache. Returns a stop.
export function connectQueries(client: QueryClient): () => void {
  const queue = createInvalidationQueue(client)
  const lines = createLineBuffer(event => queue.add(applyEvent(client, event)))
  const stopEvents = subscribeLive((event) => {
    if (event.type === 'run.events') lines.add(event)
    else {
      // Reins subscribes after Factory and snapshots the ending turn's
      // setup on plan.session, which can arrive before the next frame.
      if (event.type === 'plan.session') lines.flush()
      queue.add(applyEvent(client, event))
    }
  })
  // Anything could have been missed while disconnected. Leave polling modules
  // (Library, Stable) and local optimistic starts alone.
  const stopReconnect = subscribeReconnect(() => {
    lines.flush()
    queue.clear()
    void client.invalidateQueries({
      predicate: (query) => {
        const root = query.queryKey[0]
        return root !== 'library' && root !== 'stable' && !(root === 'reins' && query.queryKey[1] === 'starts')
      }
    })
  })
  return () => {
    stopEvents()
    stopReconnect()
    lines.flush()
    queue.clear()
  }
}
