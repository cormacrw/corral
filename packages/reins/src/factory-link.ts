import { ApiFailure, type ApiErrorBody, type Plan } from '@corral/contracts'
import type { Actor } from '@corral/core'

// What Reins needs from Factory about a conversation (D36). Factory keeps its
// data: a conversation's proposed plans and Drafts, and the recovery stops
// whose triage it is. Embedded, Factory hands Reins an object; standalone,
// Reins calls Factory's /api/reins-link routes with the app token.
export interface FactoryLink {
  // The conversation's plan versions, oldest first, for its detail
  plans(conversationId: string): Promise<Plan[]>
  // Whether `actor` may close it: an agent may not while it has a proposed
  // plan or Drafts (D11/D30); only the human's Close thread discards them
  closable(conversationId: string, actor: Actor): Promise<{ ok: true } | { ok: false, error: string }>
  // The conversation is closing, its turns stopped: its Drafts are deleted
  // and a proposed plan discarded, checked again as for closable
  closing(conversationId: string, actor: Actor): Promise<{ ok: true } | { ok: false, error: string }>
  // The human's decision on a proposed plan, which Factory carries out
  approvePlan(planId: string, actor: Actor, to: 'ready' | 'backlog'): Promise<Plan>
  discardPlan(planId: string, actor: Actor): Promise<Plan>
  // ask_question in a recovery conversation: these answers release the stop
  questionAsked(conversationId: string, questionId: string, retryOptions: string[]): Promise<void>
  // The human wrote in the conversation; an answer to `questionId` may release
  // a stopped task (D11)
  answered(conversationId: string, questionId: string | null, text: string, actor: Actor): Promise<void>
}

// Nothing to ask: Reins without Factory (a unit test)
export const NO_FACTORY: FactoryLink = {
  plans: async () => [],
  closable: async () => ({ ok: true }),
  closing: async () => ({ ok: true }),
  approvePlan: async () => {
    throw new ApiFailure(404, { code: 'not_found' })
  },
  discardPlan: async () => {
    throw new ApiFailure(404, { code: 'not_found' })
  },
  questionAsked: async () => {},
  answered: async () => {}
}

export const FACTORY_LINK_PATH = '/api/reins-link'

const TIMEOUT_MS = 60_000

// Factory over HTTP, for standalone Reins
export function factoryOverHttp(url: string, token: string): FactoryLink {
  const call = async <T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    const response = await fetch(new URL(`${FACTORY_LINK_PATH}${path}`, url), {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!response.ok) {
      // Factory's API errors keep their shape, so the web sees them as they were
      const body = await response.json().catch(() => null) as ApiErrorBody | null
      if (body?.error) throw new ApiFailure(response.status as ApiFailure['status'], body.error)
      throw new Error(`Factory refused ${method} ${path} (${response.status})`)
    }
    return await response.json() as T
  }
  const conversation = (id: string) => `/conversations/${encodeURIComponent(id)}`
  return {
    plans: id => call('GET', `${conversation(id)}/plans`),
    closable: (id, actor) => call('POST', `${conversation(id)}/closable`, { actor }),
    closing: (id, actor) => call('POST', `${conversation(id)}/closing`, { actor }),
    approvePlan: (id, actor, to) => call('POST', `/plans/${encodeURIComponent(id)}/approve`, { actor, to }),
    discardPlan: (id, actor) => call('POST', `/plans/${encodeURIComponent(id)}/discard`, { actor }),
    questionAsked: async (id, questionId, retryOptions) => {
      await call('POST', `${conversation(id)}/question`, { questionId, retryOptions })
    },
    answered: async (id, questionId, text, actor) => {
      await call('POST', `${conversation(id)}/answer`, { questionId, text, actor })
    }
  }
}
