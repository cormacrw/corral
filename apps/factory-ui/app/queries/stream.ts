import { SSE_HEARTBEAT_MS } from '@corral/contracts/client'
import type { ServerEvent } from '@corral/contracts'
import { createEventStream, type StreamState } from '#layers/ui/app/lib/sse'
import { serverEventTypes } from './dependencies'

// The app's one connection to the server's SSE stream, and its status
// (design/app-shell.md). Reconnects after drops (D12). Only app/queries
// listens to it: pages read its data with a query.
type Listener = (event: ServerEvent) => void

const listeners = new Set<Listener>()
const reconnectListeners = new Set<() => void>()
let stream: ReturnType<typeof createEventStream<ServerEvent>> | null = null
let mockConnected = false

// A phone asleep can leave the stream looking open with nothing arriving. The
// server's heartbeat tells them apart: two missed beats and it's gone.
export const STREAM_SILENCE_MS = 2 * SSE_HEARTBEAT_MS + 5000

export function subscribeLive(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Another app's stream (Reins', when it runs on its own) delivering its events
// to the same listeners, so pages can't tell which server sent them
export function forwardLive(event: ServerEvent): void {
  for (const listener of listeners) listener(event)
}

// Called when the stream comes back after a drop
export function subscribeReconnect(listener: () => void): () => void {
  reconnectListeners.add(listener)
  return () => reconnectListeners.delete(listener)
}

export function useLive() {
  const connection = useState<StreamState>('live-connection', () => 'connecting')

  function connect(): void {
    if (stream || mockConnected || typeof window === 'undefined') return
    // The static prototype has no server to stream from; its mock API sends
    // the events a write would have caused
    if (import.meta.prototype) {
      mockConnected = true
      connection.value = 'open'
      void import('#layers/factory/app/prototype/mock-api').then(({ onMockEvent }) => onMockEvent(forwardLive))
      return
    }
    stream = createEventStream<ServerEvent>({
      url: '/api/events',
      eventTypes: serverEventTypes,
      silenceMs: STREAM_SILENCE_MS,
      maxRetryMs: 15_000,
      onEvent: forwardLive,
      onReconnect: () => {
        for (const listener of reconnectListeners) listener()
      },
      onStateChange: (next) => {
        connection.value = next
      }
    })
    stream.connect()
  }

  return { connection, connect }
}
