import type { QueryClient, QueryKey } from '@tanstack/vue-query'
import { MutationObserver } from '@tanstack/vue-query'
import type { Plan, PlanMessage, PlanSession, PlanSessionDetail, RunEvent, ServerEvent } from '@corral/contracts'
import { createInvalidationQueue, upsert, writeQuery, type Update } from '#layers/ui/app/lib/query'
import { splitTurnSetup } from '#layers/factory/app/features/runs/utils/tool-steps'
import { readThread } from './read-thread'
import { isPendingId, keys } from '#layers/factory/app/queries/keys'
import { subscribeLive } from '#layers/factory/app/queries/stream'
import { reinsKeys } from './keys'

// Reins' live updates: its conversations' events (plan.session,
// plan.message) from Reins' own stream (./stream.ts) or, embedded, Factory's
// too, and Factory's plan.updated for proposals; this is where they reach
// Reins' cache. Reconnecting invalidates
// every query, Reins' included (Factory's queries/live.ts).

// A conversation started here, shown before the server has it (optimistic-plan-starts.md)
export interface PlanStart {
  session: PlanSessionDetail
  message: string
  taskRef?: string
  state: 'starting' | 'accepted' | 'failed'
  error: string | null
  sending: boolean
  // A plan.session event arrived, whose metadata is newer than the POST response
  sessionReceived: boolean
}
export type PlanStarts = Record<string, PlanStart>

type ReinsEvent = Extract<ServerEvent, { type: 'plan.session' | 'plan.message' | 'plan.updated' | 'project.deleted' }>
const isReinsEvent = (event: ServerEvent): event is ReinsEvent =>
  event.type === 'plan.session' || event.type === 'plan.message' || event.type === 'plan.updated' || event.type === 'project.deleted'

const withPlanMessage = (message: PlanMessage): Update<PlanSessionDetail> => detail => detail && {
  ...detail, messages: upsert(message.role === 'human' ? detail.messages.filter(m => !isPendingId(m.id)) : detail.messages, message)
}
const withPlan = (plan: Plan): Update<PlanSessionDetail> => detail => detail && { ...detail, plans: upsert(detail.plans, plan) }

// Each update leaves an entry that isn't loaded alone: a list built from one
// event would look complete
const set = <T>(client: QueryClient, key: QueryKey, update: Update<T>) => writeQuery(client, key, update)

// A session event changes its thread, and the start still showing it. Any
// event but a plan revision proves the server has the thread.
function writeSession(client: QueryClient, id: string, update: Update<PlanSessionDetail>, proof: Partial<PlanStart> | null): void {
  set<PlanSessionDetail>(client, reinsKeys.session(id), update)
  set<PlanStarts>(client, reinsKeys.starts(), (starts) => {
    const start = starts?.[id]
    if (!start) return starts
    return { ...starts, [id]: { ...start, session: update(start.session)!, ...(proof && { state: 'accepted', error: null, ...proof }) } }
  })
}

// A thread on screen is read, as it opens and as each reply lands (D11). Only
// an open conversation observes a session, so an observed
// session is one on screen.
const threadOnScreen = (client: QueryClient, id: string) =>
  client.getQueryCache().find({ queryKey: reinsKeys.session(id), exact: true })?.isActive() ?? false

// Writes the event into Reins' cache and returns the keys it leaves stale.
export function applyReinsEvent(client: QueryClient, event: ServerEvent): readonly QueryKey[] {
  if (!isReinsEvent(event)) return []
  switch (event.type) {
    case 'plan.session': {
      const { session } = event
      set<PlanSession[]>(client, reinsKeys.sessions(), (list) => {
        if (!list) return list
        const previous = list.find(s => s.id === session.id)
        // Read echoes keep the timestamp: preserve order for acknowledgements.
        return previous?.updatedAt === session.updatedAt ? upsert(list, session) : [session, ...list.filter(s => s.id !== session.id)]
      })
      // A finishing turn replaces the live transcript without reloading
      // the conversation. Keep its setup in the same cache update.
      let missingTranscript = false
      writeSession(client, session.id, (current) => {
        if (!current) return current
        const next = { ...current, ...session }
        const runId = current.activeRunId
        if (!runId || runId === session.activeRunId) return next
        const events = client.getQueryData<RunEvent[]>(keys.runs.transcript(runId))
        if (!events?.length) {
          missingTranscript = true
          return next
        }
        return { ...next, turnSetup: { ...current.turnSetup, [runId]: splitTurnSetup(events).setup } }
      }, { sessionReceived: true })
      return missingTranscript ? [reinsKeys.session(session.id)] : []
    }
    case 'plan.message':
      writeSession(client, event.message.sessionId, withPlanMessage(event.message), {})
      return []
    case 'plan.updated':
      writeSession(client, event.plan.sessionId, withPlan(event.plan), null)
      return []
    case 'project.deleted': {
      // A removed project's conversations go with it
      const removed = (session: { projectId: string | null }) => session.projectId === event.projectId
      const ids = (client.getQueryData<PlanSession[]>(reinsKeys.sessions()) ?? []).filter(removed).map(s => s.id)
      for (const id of ids) client.removeQueries({ queryKey: reinsKeys.session(id), exact: true })
      set<PlanSession[]>(client, reinsKeys.sessions(), list => list?.filter(s => !removed(s)))
      return [reinsKeys.sessions()]
    }
  }
}

// Feeds Reins' events from Factory's stream into the cache. Returns a stop.
export function connectReins(client: QueryClient): () => void {
  const queue = createInvalidationQueue(client)
  const reads = new MutationObserver(client, readThread)
  // Deduplicates dual-stream plan.session delivery (Factory + Reins streams)
  const lastReadAt = new Map<string, string>()
  const stop = subscribeLive((event) => {
    // A reply to the thread on screen is read before it reaches the cache, so
    // no list shows it unread
    if (event.type === 'plan.session' && event.session.unread && threadOnScreen(client, event.session.id)) {
      const { id, updatedAt } = event.session
      event = { ...event, session: { ...event.session, unread: false } }
      if (lastReadAt.get(id) !== updatedAt) {
        lastReadAt.set(id, updatedAt)
        // A failure is handled by readThread itself
        reads.mutate(id).catch(() => {})
      }
    }
    queue.add(applyReinsEvent(client, event))
  })
  return () => {
    stop()
    queue.clear()
    lastReadAt.clear()
  }
}
