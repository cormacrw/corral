import type { RunEvent } from '@corral/stable-protocol/events'
import { batchEvents, capEvent } from './event-limits.ts'

// How an app's run traffic looks: Factory's run.started/run.events/run.ended,
// an agent turn's agent.started/agent.events/agent.ended
export interface OutboxMessages<M> {
  // A batch of transcript events as the app's message
  events(events: RunEvent[]): M
  // The events a message carries if it is a batch of them, else null
  eventsOf(message: M): RunEvent[] | null
  // The run's last message
  isEnd(message: M): boolean
}

const EVENT_BATCH_MS = 500
// What a run may hold for an app that's out of reach. Past this the oldest
// transcript events go, with a note saying so; the start and end stay.
const OUTBOX_MAX_BYTES = 16 * 1024 * 1024

interface Outgoing<M> {
  message: M
  bytes: number
}

// Everything a run tells its app, in order. Events are batched; traffic the
// connection can't take yet waits here, and the run stays in hello until its
// end has gone out. There's no ack: once the socket takes a message it counts
// as sent, so a message lost in a half-dead socket stays lost. A replay after
// a reconnect only repeats what never reached a socket.
export class Outbox<M> {
  #send: (message: M) => boolean
  #messages: OutboxMessages<M>
  // Called once the end has gone out
  #onEnded: () => void
  #events: RunEvent[] = []
  #flushTimer: NodeJS.Timeout | null = null
  #waiting: Outgoing<M>[] = []
  #bytes = 0
  // The note standing in for events that had to be dropped, and how many
  #dropNote: Outgoing<M> | null = null
  #dropped = 0
  // No more transcript events once the run has ended
  #closed = false

  constructor(send: (message: M) => boolean, messages: OutboxMessages<M>, onEnded: () => void) {
    this.#send = send
    this.#messages = messages
    this.#onEnded = onEnded
  }

  // Queued for the next batch
  events(events: RunEvent[]): void {
    if (events.length === 0 || this.#closed) return
    for (const event of events) this.#events.push(capEvent(event))
    this.#flushTimer ??= setTimeout(() => this.flush(), EVENT_BATCH_MS)
  }

  note(text: string): void {
    this.events([{ type: 'system', text }])
  }

  flush(): void {
    if (this.#flushTimer) clearTimeout(this.#flushTimer)
    this.#flushTimer = null
    if (this.#events.length === 0) return
    const events = this.#events
    this.#events = []
    for (const batch of batchEvents(events)) this.post(this.#messages.events(batch))
  }

  // Flushes what's queued; later events are dropped
  close(): void {
    this.flush()
    this.#closed = true
  }

  post(message: M): void {
    if (this.#waiting.length === 0 && this.#send(message)) {
      if (this.#messages.isEnd(message)) this.#onEnded()
      return
    }
    const bytes = JSON.stringify(message).length
    this.#waiting.push({ message, bytes })
    this.#bytes += bytes
    this.#trim()
  }

  // Sends what waited, once Stable has welcomed this runner again
  drain(): void {
    let sent = 0
    while (sent < this.#waiting.length) {
      const next = this.#waiting[sent]!
      if (!this.#send(next.message)) break
      sent += 1
      this.#bytes -= next.bytes
      if (next === this.#dropNote) {
        this.#dropNote = null
        this.#dropped = 0
      }
      if (this.#messages.isEnd(next.message)) this.#onEnded()
    }
    if (sent > 0) this.#waiting.splice(0, sent)
  }

  // The newest events are the ones to keep: they hold how the run ended, and a
  // conversational turn's reply is its last message
  #trim(): void {
    while (this.#bytes > OUTBOX_MAX_BYTES) {
      const index = this.#waiting.findIndex(o => o !== this.#dropNote && this.#messages.eventsOf(o.message) !== null)
      if (index < 0) break
      const [oldest] = this.#waiting.splice(index, 1) as [Outgoing<M>]
      this.#bytes -= oldest.bytes
      this.#dropped += this.#messages.eventsOf(oldest.message)?.length ?? 0
      if (!this.#dropNote) {
        this.#dropNote = { message: this.#messages.events([]), bytes: 0 }
        this.#waiting.splice(index, 0, this.#dropNote)
      }
    }
    if (this.#dropNote) {
      this.#dropNote.message = this.#messages.events([{ type: 'system', text: `${this.#dropped} transcript events were dropped here: the server was out of reach for too long` }])
    }
  }
}
