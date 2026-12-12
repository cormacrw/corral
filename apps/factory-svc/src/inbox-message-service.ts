import { schema, type Database } from '@corral/db'
import { eq } from 'drizzle-orm'
import type { EventBus } from './events.ts'
import type { RunnerHub } from './runner-hub.ts'
import type { ReinsLink } from '@corral/contracts/app-links'
import { INBOX_CANDIDATE_STATUSES, unclaimedTaskItems } from './inbox.ts'
import { publishDelivery } from './deliveries.ts'
import { cleanMessage, fallbackMessage, messageFacts, messagePrompt, type MessageItem, type PreparedItem } from './inbox-message.ts'
import { loadTask } from './task-views.ts'
import { unclaimedDeliveryItems } from './inbox-deliveries.ts'

// Runs on arrivals, never on reads. The durable insert is also the claim:
// duplicate events and server restarts cannot dispatch a second job.
export class InboxMessages {
  #pending = Promise.resolve()
  #running = new Set<Promise<void>>()
  #unsubscribe: () => void
  #stopped = false

  #db: Database
  #events: EventBus
  #runner: RunnerHub
  #reins: Pick<ReinsLink, 'triage'>

  constructor(db: Database, events: EventBus, runner: RunnerHub, reins: Pick<ReinsLink, 'triage'>) {
    this.#db = db
    this.#reins = reins
    this.#events = events
    this.#runner = runner
    this.#unsubscribe = events.subscribe((event) => {
      if (this.#stopped) return
      if (event.type === 'task.updated' && INBOX_CANDIDATE_STATUSES.includes(event.task.status)) this.refresh(event.task.id, 'task')
      // What puts a delivery in the Inbox (a sync error, a fix's question) isn't
      // all on the event, so the Inbox's own query decides
      if (event.type === 'delivery.updated') this.refresh(event.delivery.id, 'delivery')
    })
    this.refresh()
  }

  refresh(id?: string, kind?: 'task' | 'delivery'): void {
    if (this.#stopped) return
    this.#pending = this.#pending.then(async () => {
      if (this.#stopped) return
      const [taskItems, deliveryItems] = await Promise.all([
        kind === 'delivery' ? [] : unclaimedTaskItems(this.#db, this.#reins, id),
        kind === 'task' ? [] : unclaimedDeliveryItems(this.#db, id)
      ])
      const items = [...taskItems, ...deliveryItems]
      if (items.length === 0 || this.#stopped) return
      const factsList = await messageFacts(this.#db, items.map(i => i.item))
      for (const [index, prepared] of items.entries()) {
        if (this.#stopped) return
        await this.#claim(prepared, factsList[index]!)
      }
    }).catch(error => console.error('Preparing Inbox messages failed', error))
  }

  async stop(): Promise<void> {
    this.#stopped = true
    this.#unsubscribe()
    await this.#pending
    while (this.#running.size > 0) await Promise.allSettled([...this.#running])
  }

  async #claim({ item, arrival }: PreparedItem, facts: Awaited<ReturnType<typeof messageFacts>>[number]): Promise<void> {
    const [claimed] = await this.#db.insert(schema.inboxMessages).values({ arrival, message: fallbackMessage(item, facts) })
      .onConflictDoNothing().returning()
    if (!claimed || this.#stopped) return
    // Do not await the model: neither arrivals nor subsequent items wait on it.
    const work = this.#generate(item, arrival, messagePrompt(item, facts)).finally(() => this.#running.delete(work))
    this.#running.add(work)
  }

  async #generate(item: MessageItem, arrival: string, prompt: string): Promise<void> {
    try {
      const result = await this.#runner.request({ kind: 'inbox_message', prompt })
      if (this.#stopped) return
      const message = cleanMessage(result.message)
      if (!message) throw new Error('Unusable Inbox message')
      await this.#db.update(schema.inboxMessages).set({ message }).where(eq(schema.inboxMessages.arrival, arrival))
      // Existing entity events already invalidate the Inbox query. The message
      // is keyed to its arrival, so an old completion cannot affect a new one.
      if (item.taskId) {
        this.#events.publish({ type: 'task.updated', task: await loadTask(this.#db, item.taskId) })
      } else if (item.parentId) {
        await publishDelivery(this.#db, this.#events, item.parentId)
      }
    } catch (error) {
      if (!this.#stopped) console.error(`Generating Inbox message ${arrival} failed; keeping fallback`, error instanceof Error ? error.message : error)
    }
  }
}
