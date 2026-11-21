import type { QueryClient } from '@tanstack/vue-query'
import type { ServerEvent } from '@corral/contracts'
import { forwardLive } from '#layers/factory/app/queries/stream'
import { reinsKeys } from './keys'

// Reins' own event stream (GET /api/reins/events). A Reins running on its own
// publishes only here; embedded in Factory's server it publishes on Factory's
// stream as well, and the repeat is harmless: every write is an upsert. Its
// events go to the same listeners as Factory's, so a turn's transcript and
// the conversation update however Reins runs.
const TYPES = ['plan.session', 'plan.message', 'run.events'] as const
const MAX_RETRY_MS = 30_000

export function connectReinsStream(client: QueryClient): () => void {
  if (typeof window === 'undefined' || import.meta.prototype) return () => {}
  let source: EventSource | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let retryMs = 1000
  let stopped = false
  let dropped = false

  const open = () => {
    source = new EventSource('/api/reins/events')
    for (const type of TYPES) {
      source.addEventListener(type, message => forwardLive(JSON.parse((message as MessageEvent).data) as ServerEvent))
    }
    source.addEventListener('ready', () => {
      retryMs = 1000
      // What was missed while it was down
      if (dropped) void client.invalidateQueries({ queryKey: reinsKeys.all() })
      dropped = false
    })
    source.onerror = () => {
      source?.close()
      source = null
      dropped = true
      if (stopped) return
      retry = setTimeout(open, retryMs)
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
    }
  }
  open()
  return () => {
    stopped = true
    if (retry) clearTimeout(retry)
    source?.close()
  }
}
