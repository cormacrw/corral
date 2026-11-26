import { ApiFailure, type ApiErrorBody, type PlanSession } from '@corral/contracts'
import type { Actor } from '@corral/core'
import type { Reins } from './reins.ts'
import { REINS_APP_PATH } from './routes.ts'

// A conversation another app starts in Reins, with its own id so asking
// again starts nothing new
export interface StartFor {
  id: string
  projectId: string
  title: string
  text: string
  taskRef?: string | undefined
  createdBy: Actor
  // False: `text` is only the first turn's instructions, not a message the
  // conversation shows (recovery triage, which no one wrote)
  shown?: boolean | undefined
}

// Where a recovery triage conversation stands, for Factory's Inbox: whether
// the human must answer it, and whether its first turn (the triage) is live
export interface TriageState {
  id: string
  createdAt: string
  closed: boolean
  status: PlanSession['status']
  // The first turn while it's live: `placed` once a runner has it. One with
  // no runner may never start while Juno is paused or no runner can take it.
  triage: { placed: boolean } | null
}

// What Factory asks of Reins (D36): to start a conversation (recovery triage,
// a design's build), whether a turn could start now, that approving or
// discarding a plan changed its conversation, and where triage stands. In
// this process when Reins is embedded.
export interface ReinsLink {
  // Throws the API failure a message would get: no runner, Juno paused
  ready(): Promise<void>
  startFor(input: StartFor): Promise<{ id: string, created: boolean }>
  planApproved(conversationId: string): Promise<void>
  // Its plan changed in Factory (discarded): Reins tells the web
  planChanged(conversationId: string): Promise<void>
  // Unknown ids are left out
  triage(conversationIds: string[]): Promise<TriageState[]>
}

export function reinsInProcess(reins: () => Reins): ReinsLink {
  return {
    ready: () => reins().conversations.assertTurnPossible(),
    startFor: input => reins().conversations.startFor(input),
    planApproved: id => reins().conversations.planApproved(id),
    planChanged: id => reins().conversations.planChanged(id),
    triage: ids => reins().conversations.triage(ids)
  }
}

const TIMEOUT_MS = 30_000

export function reinsOverHttp(url: string, token: string): ReinsLink {
  const call = async <T>(path: string, body: unknown = {}): Promise<T> => {
    const response = await fetch(new URL(`${REINS_APP_PATH}${path}`, url), {
      method: 'POST',
      headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    }).catch(() => {
      throw new ApiFailure(503, { code: 'app_unavailable', app: 'reins' })
    })
    if (!response.ok) {
      const failure = await response.json().catch(() => null) as ApiErrorBody | null
      if (failure?.error) throw new ApiFailure(response.status as ApiFailure['status'], failure.error)
      throw new ApiFailure(503, { code: 'app_unavailable', app: 'reins' })
    }
    return await response.json() as T
  }
  return {
    ready: async () => {
      await call('/ready')
    },
    startFor: input => call('/conversations', input),
    planApproved: async (id) => {
      await call(`/conversations/${encodeURIComponent(id)}/plan-approved`)
    },
    planChanged: async (id) => {
      await call(`/conversations/${encodeURIComponent(id)}/plan-changed`)
    },
    triage: async ids => ids.length === 0 ? [] : (await call<{ conversations: TriageState[] }>('/triage', { ids })).conversations
  }
}
