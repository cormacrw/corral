import type { RunEvent } from '@corral/stable-protocol/events'
import { STABLE_MAX_MESSAGE_BYTES } from '@corral/stable-protocol/protocol'

// Sizes are in characters, which is close enough. These sit far above normal
// agent output: they only stop a huge line from reaching the app whole,
// where one message past the socket's limit would cut off every run here.
export const MAX_BATCH_CHARS = STABLE_MAX_MESSAGE_BYTES / 100
export const MAX_EVENT_CHARS = MAX_BATCH_CHARS / 4

function cut(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[Cut by Corral: ${(text.length - limit).toLocaleString('en')} more characters]`
}

const MAX_INPUT_FIELDS = 64
const MAX_KEY_CHARS = 128
const EVENT_OVERHEAD_CHARS = 80

// Keeps the fields web reads from a tool call, such as file_path
function capInput(input: unknown, size: number): unknown {
  if (typeof input === 'string') return cut(input, MAX_EVENT_CHARS)
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return `[Cut by Corral: ${size.toLocaleString('en')} characters]`
  const allFields = Object.entries(input)
  if (allFields.length === 0) return {}
  const kept = allFields.slice(0, MAX_INPUT_FIELDS)
  const share = Math.max(64, Math.floor(MAX_EVENT_CHARS / kept.length))
  const out = Object.fromEntries(kept.map(([key, value]) => {
    const safeKey = key.length <= MAX_KEY_CHARS ? key : `${key.slice(0, MAX_KEY_CHARS)}…`
    if (typeof value === 'string') return [safeKey, cut(value, share)]
    const length = JSON.stringify(value)?.length ?? 0
    return [safeKey, length <= share ? value : `[Cut by Corral: ${length.toLocaleString('en')} characters]`]
  }))
  if (allFields.length > MAX_INPUT_FIELDS) {
    out._corralTruncatedFields = allFields.length - MAX_INPUT_FIELDS
  }
  return out
}

export function capEvent(event: RunEvent): RunEvent {
  switch (event.type) {
    case 'system':
    case 'message':
    case 'thinking':
      return event.text.length <= MAX_EVENT_CHARS ? event : { ...event, text: cut(event.text, MAX_EVENT_CHARS) }
    case 'tool_result':
      return event.output.length <= MAX_EVENT_CHARS ? event : { ...event, output: cut(event.output, MAX_EVENT_CHARS) }
    case 'tool_call': {
      const size = JSON.stringify(event.input)?.length ?? 0
      return size <= MAX_EVENT_CHARS ? event : { ...event, input: capInput(event.input, size) }
    }
    default:
      return event
  }
}

function eventChars(event: RunEvent): number {
  switch (event.type) {
    case 'tool_result': return EVENT_OVERHEAD_CHARS + event.output.length
    case 'tool_call': return EVENT_OVERHEAD_CHARS + (JSON.stringify(event.input)?.length ?? 0)
    case 'usage': return EVENT_OVERHEAD_CHARS
    default: return EVENT_OVERHEAD_CHARS + event.text.length
  }
}

// In order, each under MAX_BATCH_CHARS unless a single event is
export function batchEvents(events: RunEvent[]): RunEvent[][] {
  const batches: RunEvent[][] = [[]]
  let size = 0
  for (const event of events) {
    const chars = eventChars(event)
    if (size + chars > MAX_BATCH_CHARS && size > 0) {
      batches.push([])
      size = 0
    }
    batches.at(-1)!.push(event)
    size += chars
  }
  return batches
}
