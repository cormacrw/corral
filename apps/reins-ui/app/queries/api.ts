import type { ApiErrorBody, PlanThreadItem, PmActionDecision, RunEvent } from '@corral/contracts'
import type { AgentRuntime, PlanApprovalTarget } from '@corral/core'
import { interpolatePath, requestJson } from '#layers/ui/app/lib/http'
import { api } from '#layers/factory/app/queries/api'
import { ApiError, describeApiError } from '#layers/factory/app/queries/client'
import type { ReinsEndpoint, ReinsRequest, ReinsResponse } from './endpoints'

// Reins' own client. Reins is its own service (D36): the shell proxies
// /api/reins to it, and nothing here goes through Factory's `api`. Its server
// answers errors in Factory's shape, so failures are the same ApiError.

type Args<K extends ReinsEndpoint> = ReinsRequest<K> extends undefined ? [request?: { keepalive?: boolean }] : [request: ReinsRequest<K> & { keepalive?: boolean }]

async function call<K extends ReinsEndpoint>(key: K, ...[request]: Args<K>): Promise<ReinsResponse<K>> {
  // The static prototype answers from fixtures instead (app/prototype)
  if (import.meta.prototype) {
    const { mockReins } = await import('#layers/reins/app/prototype/mock-api')
    return mockReins(key, request as ReinsRequest<K>)
  }
  const { params, body, keepalive } = (request ?? {}) as { params?: Record<string, string>, body?: unknown, keepalive?: boolean }
  const [method, pattern] = key.split(' ') as [string, string]
  return requestJson<ReinsResponse<K>>(`/api/reins${interpolatePath(pattern, params)}`, {
    method,
    body,
    keepalive,
    onUnexpected: status => new ApiError(status, null, `Unexpected response (${status})`),
    onError: (status, data) => {
      const error = (data as ApiErrorBody | null)?.error ?? null
      return new ApiError(status, error, describeApiError(status, error))
    }
  })
}

// Everything Reins' pages ask its server for
export const reinsApi = {
  sessions: () => call('GET /sessions'),
  session: (id: string) => call('GET /sessions/:id', { params: { id } }),
  start: (projectId: string | null, text: string, taskRef?: string, runtime?: AgentRuntime, id?: string) =>
    call('POST /sessions', { body: { projectId, text, ...(id && { id }), ...(taskRef && { taskRef }), ...(runtime && { runtime }) } }),
  message: (id: string, text: string, taskRef?: string) => call('POST /sessions/:id/messages', { params: { id }, body: { text, ...(taskRef && { taskRef }) } }),
  resolveAction: (sessionId: string, actionId: string, decision: PmActionDecision) =>
    call('POST /sessions/:id/actions/:actionId', { params: { id: sessionId, actionId }, body: { decision } }),
  close: (id: string, options?: { keepalive?: boolean }) => call('POST /sessions/:id/close', { params: { id }, ...options }),
  read: (id: string) => call('POST /sessions/:id/read', { params: { id } }),
  // A turn's steps are Reins'; turns from before Reins ran its own are Factory's runs
  transcript: async (id: string): Promise<RunEvent[]> => {
    try {
      return await call('GET /turns/:id/transcript', { params: { id } })
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return await api.runs.transcript(id)
      throw error
    }
  },
  approve: (planId: string, to: PlanApprovalTarget) => call('POST /plans/:id/approve', { params: { id: planId }, body: { to } }),
  // Until the server's shape settles, a bare list or `{ items }`
  attention: async (): Promise<PlanThreadItem[]> => {
    const data = await call('GET /attention') as PlanThreadItem[] | { items?: PlanThreadItem[] } | null
    return Array.isArray(data) ? data : data?.items ?? []
  }
}
