import type { QueryClient } from '@tanstack/vue-query'
import type { ServerEvent } from '@corral/contracts'
import { createEventStream } from '#layers/ui/app/lib/sse'
import { forwardLive, STREAM_SILENCE_MS } from '#layers/factory/app/queries/stream'
import { reinsKeys } from './keys'

// Reins' own event stream (GET /api/reins/events). A Reins running on its own
// publishes only here; embedded in Factory's server it publishes on Factory's
// stream as well. Its events go to the same listeners as Factory's, so a turn's
// transcript and the conversation update however Reins runs.
const TYPES = ['plan.session', 'plan.message', 'run.events'] as const

export function connectReinsStream(client: QueryClient): () => void {
  if (typeof window === 'undefined' || import.meta.prototype) return () => {}
  const stream = createEventStream<ServerEvent>({
    url: '/api/reins/events',
    eventTypes: TYPES,
    silenceMs: STREAM_SILENCE_MS,
    maxRetryMs: 30_000,
    onEvent: forwardLive,
    // What was missed while Reins' stream was down
    onReconnect: () => {
      void client.invalidateQueries({ queryKey: reinsKeys.all() })
    }
  })
  stream.connect()
  return stream.stop
}
