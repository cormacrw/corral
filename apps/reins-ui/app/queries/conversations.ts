import { errorText } from '@corral/core'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import type { QueryClient } from '@tanstack/vue-query'
import type { Plan, PlanMessage, PlanSession, PlanSessionDetail, PmActionDecision } from '@corral/contracts'
import type { AgentRuntime, PlanApprovalTarget } from '@corral/core'
import { computed, watch } from 'vue'
import { cloneMock } from '#layers/ui/app/lib/mock'
import { defineMutation, invalidateKeys, writeQuery } from '#layers/ui/app/lib/query'
import { markRead, type InboxSource } from '#layers/factory/app/queries/inbox'
import { isPendingId, keys, pendingId } from '#layers/factory/app/queries/keys'
import { reinsApi } from './api'
import type { PlanStart, PlanStarts } from './events'
import { reinsKeys } from './keys'

// Reins' conversations (the Plan sessions they were). Approving a plan and
// closing a thread change Factory's tasks and Drafts too, and the Inbox lists
// the threads waiting on you, so those keys are Factory's.
export const planSessionsQuery = () => queryOptions({ queryKey: reinsKeys.sessions(), queryFn: () => reinsApi.sessions() })
export const planSessionQuery = (id: string) => queryOptions({ queryKey: reinsKeys.session(id), queryFn: () => reinsApi.session(id) })
// A turn's steps, under the run transcript key that its live run.events write to
export const turnTranscriptQuery = (id: string) => queryOptions({ queryKey: keys.runs.transcript(id), queryFn: () => reinsApi.transcript(id), structuralSharing: false })

// The session of a thread on screen, which reads it while unread
export function useThreadSession(id: () => string, enabled: () => boolean = () => true) {
  const detail = useQuery(computed(() => ({ ...planSessionQuery(id()), enabled: enabled() })))
  const read = useMutation(markRead)
  let attempted: string | null = null
  watch([id, enabled, () => detail.data.value], ([currentId, isEnabled, session]) => {
    if (!isEnabled || !session || (session.id && session.id !== currentId) || !session.unread) return
    const token = `${currentId}:${session.updatedAt ?? ''}`
    if (attempted === token) return
    attempted = token
    read.mutate({ type: 'plan_thread', id: currentId })
  }, { immediate: true })
  return detail
}

export const approvePlan = defineMutation<Plan, { planId: string, to: PlanApprovalTarget }>({
  mutationFn: ({ planId, to }) => reinsApi.approve(planId, to),
  invalidates: [reinsKeys.sessions(), keys.drafts.all(), keys.tasks.lists(), keys.inbox()]
})

// The confirmation card's answer: the PM's turn and its events bring the rest
export const resolvePlanAction = defineMutation<PlanMessage, { sessionId: string, messageId: string, decision: PmActionDecision }>({
  mutationFn: ({ sessionId, messageId, decision }) => reinsApi.resolveAction(sessionId, messageId, decision),
  invalidates: ({ sessionId }) => [reinsKeys.session(sessionId)]
})

// For a page being closed: the request has to outlive it, and nothing is left
// to invalidate
export const closePlanThreadOnExit = (id: string) => reinsApi.close(id, { keepalive: true })

// Closing discards the thread's Drafts and unapproved plans
export const closePlanThread = defineMutation<PlanSession, string>({
  mutationFn: id => reinsApi.close(id),
  invalidates: [reinsKeys.sessions(), keys.drafts.all(), keys.inbox()]
})

export const changePlanModel = defineMutation<PlanSession, { id: string, model: string | null }>({
  mutationFn: ({ id, model }) => reinsApi.setModel(id, model),
  write: (client, { id, model }) => {
    writeQuery<PlanSessionDetail>(client, reinsKeys.session(id), session => session && { ...session, model })
    writeQuery<PlanSession[]>(client, reinsKeys.sessions(), sessions => sessions?.map(s => s.id === id ? { ...s, model } : s))
  },
  invalidates: []
})

export const sendPlanMessage = defineMutation<PlanMessage, { id: string, text: string, taskRef?: string }>({
  mutationFn: ({ id, text, taskRef }) => reinsApi.message(id, text, taskRef),
  invalidates: [keys.inbox()],
  // Whether the PM's turn is still running is only known to the server
  refreshes: (_, { id }) => [reinsKeys.session(id)]
})

const copy = cloneMock

// Threads started here (optimistic-plan-starts.md). The new-session page seeds
// one before navigating to it and the POST runs after, so the thread shows at
// once. Kept in the cache, so events reach a start whether or not its thread
// is mounted, and the POST's result lands after navigation away.
export function usePlanStarts() {
  const client = useQueryClient()
  const query = useQuery({ queryKey: reinsKeys.starts(), queryFn: () => ({}) as PlanStarts, initialData: {} as PlanStarts, enabled: false, staleTime: Infinity, gcTime: Infinity })
  const entries = computed(() => query.data.value ?? {})
  const current = (id: string) => client.getQueryData<PlanStarts>(reinsKeys.starts())?.[id]
  const update = (id: string, change: (start: PlanStart) => Partial<PlanStart>) =>
    writeQuery<PlanStarts>(client, reinsKeys.starts(), starts => starts?.[id] ? { ...starts, [id]: { ...starts[id], ...change(starts[id]) } } : starts)

  function seed(projectId: string | null, message: string, runtime: AgentRuntime, taskRef?: string, model: string | null = null): string {
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const text = message || `Refine ${taskRef}`
    const session: PlanSessionDetail = {
      id, projectId, runtime, model, title: text.split('\n')[0]!.slice(0, 60), preview: message,
      unread: false, closed: false, status: 'none', activeRunId: null, createdAt: now, updatedAt: now,
      messages: [{ id: pendingId(id), sessionId: id, role: 'human', kind: 'message', text, recommendation: null, options: null, planId: null, runId: null, createdAt: now }], plans: []
    }
    client.setQueryData<PlanStarts>(reinsKeys.starts(), starts => ({ ...starts, [id]: { session, message, taskRef, state: 'starting', error: null, sending: false, sessionReceived: false } }))
    client.setQueryData(reinsKeys.session(id), copy(session))
    return id
  }

  // Events can beat the POST response: their messages, plans and (from a
  // plan.session) metadata are newer
  function accept(id: string, saved: PlanSessionDetail) {
    const start = current(id)
    if (!start) return
    const messages = new Map(saved.messages.map(m => [m.id, m]))
    for (const message of start.session.messages) {
      if (!isPendingId(message.id)) messages.set(message.id, message)
    }
    const plans = new Map(saved.plans.map(plan => [plan.id, plan]))
    for (const plan of start.session.plans) plans.set(plan.id, plan)
    const session = { ...saved, ...(start.sessionReceived ? start.session : {}), messages: [...messages.values()], plans: [...plans.values()] }
    update(id, () => ({ session, sessionReceived: true, state: 'accepted', error: null }))
    client.setQueryData(reinsKeys.session(id), copy(session))
  }

  async function start(id: string) {
    const entry = current(id)
    if (!entry || entry.state === 'accepted' || entry.sending) return
    update(id, () => ({ sending: true, state: 'starting', error: null }))
    try {
      const { projectId, runtime, model } = entry.session
      accept(id, await reinsApi.start({ id, projectId, runtime, model, text: entry.message, ...(entry.taskRef && { taskRef: entry.taskRef }) }))
    } catch (error) {
      // A live message or session proves acceptance even if the response was lost
      update(id, start => start.state === 'accepted' ? {} : { state: 'failed', error: errorText(error) })
    } finally {
      update(id, () => ({ sending: false }))
    }
  }

  return { entries, seed, start }
}

// What Reins adds to Factory's Inbox: the conversations waiting on you, read
// through Reins. Registered by plugins/reins.client.ts.
export const reinsInboxSource: InboxSource = {
  types: ['plan_thread'],
  items: () => reinsApi.attention(),
  read: id => reinsApi.read(id),
  markedRead: (client: QueryClient, id: string) => {
    writeQuery<PlanSessionDetail>(client, reinsKeys.session(id), session => session && { ...session, unread: false })
    writeQuery<PlanSession[]>(client, reinsKeys.sessions(), sessions => sessions?.map(session => session.id === id ? { ...session, unread: false } : session))
  },
  onReadError: (client: QueryClient, id: string) => {
    void invalidateKeys(client, [reinsKeys.session(id), reinsKeys.sessions()])
  }
}
