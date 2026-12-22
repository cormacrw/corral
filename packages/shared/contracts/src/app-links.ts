import type { DesignStoryRef, DesignVersion } from './design.ts'
import { ApiFailure } from './api-failure.ts'
import type { ApiErrorBody } from './errors.ts'
import type { Plan } from './plans.ts'
import { AGENT_ROLES, type Actor } from '@corral/core'
import { z } from 'zod'

// An actor another service sends over a link, as core's Actor (extra fields
// like `viaPm` and `sessionId` pass through)
export const actorSchema = z.union([
  z.object({ kind: z.literal('human'), userId: z.string() }).loose(),
  z.object({ kind: z.literal('agent'), role: z.enum(AGENT_ROLES), runId: z.string() }).loose(),
  z.object({ kind: z.literal('system'), component: z.enum(['scheduler', 'server']) })
])

// How Corral's services ask each other for things (D36, D38): each link's
// interface, and its client over HTTP with the shared app token. A service
// embedded in another's process (the demo, tests) hands over an object
// instead. Backend only; the web app never imports this.

// Each app's id on Stable (D34)
export const REINS_APP = 'reins'
export const LIBRARY_APP = 'library'
// Design's GitHub reads (D41): the agent capability's `github` jobs, as
// Library's. Its builds and sessions go through its own capability, as
// DESIGN_APP, and Stable takes one contract per app.
export const DESIGN_READS_APP = 'design-reads'

// Where other apps reach Reins with the shared app token (D36)
export const REINS_APP_PATH = '/api/reins/app'

// ── Reins, as Factory asks it ─────────────────────────────────────────────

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

// Only dispatch of the first recovery turn affects the task's Inbox item.
export interface TriageState {
  id: string
  createdAt: string
  closed: boolean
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

const REINS_TIMEOUT_MS = 30_000

export function reinsOverHttp(url: string, token: string): ReinsLink {
  const call = async <T>(path: string, body: unknown = {}): Promise<T> => {
    const response = await fetch(new URL(`${REINS_APP_PATH}${path}`, url), {
      method: 'POST',
      headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REINS_TIMEOUT_MS)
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

// ── Factory, as Reins asks it ─────────────────────────────────────────────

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

const FACTORY_TIMEOUT_MS = 60_000

// Factory over HTTP, for standalone Reins
export function factoryOverHttp(url: string, token: string): FactoryLink {
  const call = async <T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    const response = await fetch(new URL(`${FACTORY_LINK_PATH}${path}`, url), {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(FACTORY_TIMEOUT_MS)
    }).catch(() => {
      throw new ApiFailure(503, { code: 'app_unavailable', app: 'factory' })
    })
    if (!response.ok) {
      // Factory's API errors keep their shape, so the web sees them as they were
      const body = await response.json().catch(() => null) as ApiErrorBody | null
      if (body?.error) throw new ApiFailure(response.status as ApiFailure['status'], body.error)
      throw new ApiFailure(503, { code: 'app_unavailable', app: 'factory' })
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

// Factory reads a frozen session version for get_design and build pins (D41),
// and tells Design the build tasks pinned to each version as they change,
// for the session's sent strip and the component's origin.
export interface DesignLink {
  // The latest version without a number
  getVersion(sessionId: string, number?: number): Promise<{
    version: DesignVersion
    spec: string
    bundle: { dataBase64: string }
    screenshots: (DesignStoryRef & { fileName: string, contentType: string, dataBase64: string })[]
  }>
  // Oldest first
  listVersions(sessionId: string): Promise<DesignVersion[]>
  // Every build task pinned to the version now, replacing what was there
  buildTasks(versionId: string, tasks: DesignVersion['tasks']): Promise<void>
  // Send to Factory (D41) once the human confirms the PM's card (D30):
  // freezes the session's preview as its next version
  sendVersion(sessionId: string, note: string): Promise<DesignVersion>
}

// Why Design refused (no such session or version, or it can't send now),
// with a message a person can read: the shape of Design's own SessionError
export class DesignLinkError extends Error {
  readonly status: 404 | 409
  readonly code: string
  constructor(status: 404 | 409, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

// Where Factory reaches standalone Design with the shared app token (D36)
export const DESIGN_LINK_PATH = '/api/design/app'

export function designOverHttp(url: string, token: string): DesignLink {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(new URL(`${DESIGN_LINK_PATH}${path}`, url), {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      // Sending waits for a runner's screenshots
      signal: AbortSignal.timeout(path.endsWith('/versions') && method === 'POST' ? 10 * 60_000 : 60_000)
    }).catch(() => {
      throw new ApiFailure(503, { code: 'app_unavailable', app: 'design' })
    })
    if (!response.ok) {
      const error = await response.json().catch(() => null) as { error?: { code: string, message?: string } } | null
      if (error?.error && (response.status === 404 || response.status === 409)) throw new DesignLinkError(response.status, error.error.code, error.error.message ?? error.error.code)
      throw new ApiFailure(503, { code: 'app_unavailable', app: 'design' })
    }
    return response.status === 204 ? undefined as T : await response.json() as T
  }
  const session = (id: string) => `/sessions/${encodeURIComponent(id)}`
  return {
    getVersion: (sessionId, number) => call('GET', `${session(sessionId)}/versions/${number ?? 'latest'}`),
    listVersions: sessionId => call('GET', `${session(sessionId)}/versions`),
    buildTasks: async (versionId, tasks) => call('PUT', `/versions/${encodeURIComponent(versionId)}/tasks`, { tasks }),
    sendVersion: (sessionId, note) => call('POST', `${session(sessionId)}/versions`, { note })
  }
}

// ── Factory, as Design asks it ────────────────────────────────────────────

// A designer agent as Design places a session turn (D41): its controls and
// how many of Factory's design runs it has active now. Design adds its own
// running turns, so concurrency counts both apps' work.
export interface DesignerLoad {
  id: string
  name: string
  runtime: string
  model: string | null
  concurrency: number
  paused: boolean
  factoryRuns: number
}

export interface FactoryDesignersLink {
  designers(): Promise<DesignerLoad[]>
  // Design sent a session's next version (D41): pinned tasks that haven't
  // started show the pin as stale. Optional so an older link still works.
  versionSent?(version: DesignVersion): Promise<void>
}

export const FACTORY_DESIGN_LINK_PATH = '/api/design-link'

export function factoryDesignersOverHttp(url: string, token: string): FactoryDesignersLink {
  return {
    designers: async () => {
      const response = await fetch(new URL(`${FACTORY_DESIGN_LINK_PATH}/designers`, url), {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REINS_TIMEOUT_MS)
      }).catch(() => {
        throw new ApiFailure(503, { code: 'app_unavailable', app: 'factory' })
      })
      if (!response.ok) throw new ApiFailure(503, { code: 'app_unavailable', app: 'factory' })
      return await response.json() as DesignerLoad[]
    },
    versionSent: async (version) => {
      const response = await fetch(new URL(`${FACTORY_DESIGN_LINK_PATH}/versions`, url), {
        method: 'POST',
        headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(version),
        signal: AbortSignal.timeout(REINS_TIMEOUT_MS)
      }).catch(() => {
        throw new ApiFailure(503, { code: 'app_unavailable', app: 'factory' })
      })
      if (!response.ok) throw new ApiFailure(503, { code: 'app_unavailable', app: 'factory' })
    }
  }
}
