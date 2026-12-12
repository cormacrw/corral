// Shared EventSource lifecycle with exponential backoff, heartbeat silence
// detection, wake recovery (visibilitychange / pageshow) and safe JSON parsing.
export type StreamState = 'connecting' | 'open' | 'reconnecting'

export interface EventStreamOptions<TEvent> {
  url: string
  eventTypes: readonly string[]
  silenceMs?: number
  maxRetryMs?: number
  onEvent: (event: TEvent) => void
  onReconnect?: () => void
  onStateChange?: (state: StreamState) => void
}

export function createEventStream<TEvent>(options: EventStreamOptions<TEvent>) {
  const { url, eventTypes, silenceMs, maxRetryMs = 15_000, onEvent, onReconnect, onStateChange } = options
  let source: EventSource | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryMs = 1000
  let lastHeard = 0
  let state: StreamState = 'connecting'
  let stopped = false
  let watchingReturn = false

  function setState(next: StreamState): void {
    state = next
    onStateChange?.(next)
  }

  function clearRetry(): void {
    if (!retryTimer) return
    clearTimeout(retryTimer)
    retryTimer = null
  }

  function closeSource(): void {
    source?.close()
    source = null
  }

  function checkStream(): void {
    if (stopped || document.visibilityState !== 'visible') return
    if (source?.readyState === EventSource.OPEN && (!silenceMs || Date.now() - lastHeard < silenceMs)) return
    closeSource()
    clearRetry()
    retryMs = 1000
    setState('reconnecting')
    connect()
  }

  function connect(): void {
    if (stopped || source || typeof window === 'undefined') return
    source = new EventSource(url)
    if (silenceMs && !watchingReturn) {
      watchingReturn = true
      document.addEventListener('visibilitychange', checkStream)
      window.addEventListener('pageshow', checkStream)
    }
    lastHeard = Date.now()
    const heard = () => {
      lastHeard = Date.now()
    }
    for (const type of eventTypes) {
      source.addEventListener(type, (message) => {
        heard()
        let event: TEvent
        try {
          event = JSON.parse((message as MessageEvent).data) as TEvent
        } catch {
          // Ignore malformed event frames rather than tearing down the stream
          return
        }
        // Outside the try so a handler bug still surfaces in the console
        onEvent(event)
      })
    }
    source.addEventListener('ping', heard)
    source.addEventListener('ready', () => {
      heard()
      const wasReconnecting = state === 'reconnecting'
      setState('open')
      retryMs = 1000
      if (wasReconnecting) onReconnect?.()
    })
    source.onerror = () => {
      closeSource()
      setState('reconnecting')
      if (stopped) return
      clearRetry()
      retryTimer = setTimeout(connect, retryMs)
      retryMs = Math.min(retryMs * 2, maxRetryMs)
    }
  }

  function stop(): void {
    stopped = true
    clearRetry()
    closeSource()
    if (watchingReturn && typeof document !== 'undefined') {
      watchingReturn = false
      document.removeEventListener('visibilitychange', checkStream)
      window.removeEventListener('pageshow', checkStream)
    }
  }

  return { connect, stop }
}
