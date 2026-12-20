import { planMessageFields } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import type { NewPlanMessageFields, Plan, PlanMessage, PlanSessionDetail, RunEvent } from '@corral/contracts'
import { cloneMock } from '#layers/ui/app/lib/mock'
import { ApiError } from '#layers/factory/app/queries/client'
import * as factory from '#layers/factory/app/prototype/fixtures'
import { drafts, emit } from '#layers/factory/app/prototype/mock-api'
import type { ReinsEndpoint, ReinsEndpoints, ReinsRequest, ReinsResponse } from '#layers/reins/app/queries/endpoints'
import { STOP_ASKING } from '#layers/reins/app/features/plan/utils/plan-questions'
import * as f from './fixtures'

// The Reins API for the static prototype (`pnpm prototype`, D20), answered
// from ./fixtures in memory. Writes change them for the session; reload resets
// everything. Proposed plans, their Drafts and the tasks are Factory's
// fixtures, as on the server. Events go out on Factory's mock stream, which
// Reins' still share.

function notFound(): never {
  throw new ApiError(404, { code: 'not_found' }, 'Not found')
}

function session(id: string): PlanSessionDetail {
  const s = f.planSessions.find(x => x.id === id) ?? notFound()
  return { ...s, messages: f.planMessages[id] ?? [], plans: factory.plans[id] ?? [] }
}

let nextId = 0
function postMessage(sessionId: string, message: NewPlanMessageFields, links: { planId?: string, runId?: string } = {}): PlanMessage {
  const m: PlanMessage = { planId: null, runId: null, ...links, ...planMessageFields.parse(message), id: `mock-m-${++nextId}`, sessionId, createdAt: new Date().toISOString() }
  ;(f.planMessages[sessionId] ??= []).push(m)
  emit({ type: 'plan.message', message: m })
  return m
}

// Juno's reply, from fixtures.grilling: the next question, or the plan once
// they run out or you say stop
function pmReply(sessionId: string, text: string): void {
  const s = f.planSessions.find(x => x.id === sessionId)
  const script = f.grilling[sessionId]
  if (!s || !script || !s.projectId) return
  const question = text === STOP_ASKING ? undefined : script.questions.shift()
  if (question) {
    postMessage(sessionId, { role: 'pm', kind: 'question', ...question })
    Object.assign(s, { status: 'question', preview: question.text, updatedAt: new Date().toISOString() })
  } else {
    const previous = factory.plans[sessionId] ?? []
    const plan: Plan = {
      ...script.plan, id: `mock-plan-${++nextId}`, sessionId, projectId: s.projectId, parentId: null, version: previous.length + 1,
      deliveries: [], status: 'proposed', approvedAt: null, createdAt: new Date().toISOString()
    }
    ;(factory.plans[sessionId] ??= []).push(plan)
    emit({ type: 'plan.updated', plan })
    const summary = `Here is a plan with ${plan.tasks.length} tasks. Approve it to put them on the board.`
    postMessage(sessionId, { role: 'pm', kind: 'message', text: summary }, { planId: plan.id })
    Object.assign(s, { status: 'needs_approval', preview: summary, updatedAt: new Date().toISOString() })
  }
  emit({ type: 'plan.session', session: s })
}

type Routes = { [K in ReinsEndpoint]: (request: ReinsEndpoints[K]['request']) => ReinsResponse<K> }
const routes: Routes = {
  'GET /sessions': () => f.planSessions,
  'POST /sessions': ({ body }) => {
    const { id = crypto.randomUUID(), projectId = null, text = '', runtime = DEFAULT_AGENT_RUNTIME, model = null, taskRef } = body
    const existing = f.planSessions.find(s => s.id === id)
    if (existing) {
      if (existing.projectId !== projectId) throw new ApiError(409, { code: 'conflict', constraint: 'plan_session_project' }, 'Session belongs to another project')
      return session(id)
    }
    const now = new Date().toISOString()
    f.planSessions.unshift({ id, projectId, runtime, model, title: text.split('\n')[0]!.slice(0, 60) || 'New session', preview: text, unread: false, closed: false, status: 'none', activeRunId: null, createdAt: now, updatedAt: now })
    postMessage(id, { role: 'human', kind: 'message', text: text || `Refine ${taskRef}` })
    emit({ type: 'plan.session', session: f.planSessions[0]! })
    setTimeout(() => {
      postMessage(id, { role: 'pm', kind: 'message', text: 'I will help you work through this plan.' })
    }, 1800)
    return session(id)
  },
  'PATCH /sessions/:id': ({ params, body }) => {
    const saved = f.planSessions.find(s => s.id === params.id) ?? notFound()
    saved.model = body.model
    emit({ type: 'plan.session', session: saved })
    return saved
  },
  'GET /sessions/:id': ({ params }) => session(params.id),
  // The fixtures' turns are Factory's runs, so the client falls back to them
  'GET /turns/:id/transcript': () => notFound(),
  // Approving moves the plan's Drafts to Ready or the Backlog
  'POST /plans/:id/approve': ({ params, body }) => {
    const plan = Object.values(factory.plans).flat().find(p => p.id === params.id) ?? notFound()
    const to = body?.to ?? 'ready'
    Object.assign(plan, { status: 'approved', approvedAt: new Date().toISOString(), tasks: plan.tasks.map(p => p.status === 'draft' ? { ...p, status: to } : p) })
    for (const t of factory.tasks.filter(t => plan.tasks.some(p => p.taskId === t.id) && t.status === 'draft')) {
      Object.assign(t, { status: to, draftSession: null })
      emit({ type: 'task.updated', task: t })
    }
    const s = f.planSessions.find(x => x.id === plan.sessionId)
    if (s) emit({ type: 'plan.session', session: Object.assign(s, { status: 'none', closed: true, unread: false }) })
    emit({ type: 'plan.updated', plan })
    emit({ type: 'plan.drafts', projectId: plan.projectId, sessions: drafts(plan.projectId) })
    return plan
  },
  // Closing discards only Drafts and unapproved plans, as the real endpoint does.
  'POST /sessions/:id/close': ({ params }) => {
    const s = f.planSessions.find(x => x.id === params.id) ?? notFound()
    for (const task of factory.tasks.filter(t => t.draftSession?.id === s.id)) {
      if (task.status === 'draft') {
        factory.tasks.splice(factory.tasks.indexOf(task), 1)
        emit({ type: 'task.deleted', taskId: task.id, projectId: task.projectId })
      } else {
        Object.assign(task, { draftSession: null })
      }
    }
    for (const plan of factory.plans[s.id] ?? []) {
      if (plan.status === 'proposed') {
        plan.status = 'discarded'
        emit({ type: 'plan.updated', plan })
      }
    }
    Object.assign(s, { closed: true, unread: false, status: 'none', activeRunId: null })
    emit({ type: 'plan.session', session: s })
    if (s.projectId) emit({ type: 'plan.drafts', projectId: s.projectId, sessions: drafts(s.projectId) })
    return s
  },
  // Decides a confirm card as the real endpoint does, without running the tool
  'POST /sessions/:id/actions/:actionId': ({ params, body }) => {
    const s = f.planSessions.find(x => x.id === params.id) ?? notFound()
    const message = f.planMessages[s.id]?.find(m => m.id === params.actionId && m.pendingAction) ?? notFound()
    const action = message.pendingAction!
    if (action.status !== 'pending') return message
    Object.assign(action, body.decision === 'confirm' ? { status: 'confirmed', result: 'Done.' } : { status: 'cancelled' })
    emit({ type: 'plan.message', message })
    postMessage(s.id, { role: 'pm', kind: 'action_result', text: body.decision === 'confirm' ? `Confirmed: ${action.summary}. Done.` : `Cancelled: ${action.summary}. Nothing was changed.` })
    emit({ type: 'plan.session', session: Object.assign(s, { unread: true, updatedAt: new Date().toISOString() }) })
    return message
  },
  'POST /sessions/:id/read': ({ params }) => {
    const s = Object.assign(f.planSessions.find(s => s.id === params.id) ?? notFound(), { unread: false })
    emit({ type: 'plan.session', session: s, markedRead: true })
    return s
  },
  'POST /sessions/:id/messages': ({ params, body }) => {
    const s = f.planSessions.find(x => x.id === params.id) ?? notFound()
    const { text = '' } = body
    const message = postMessage(s.id, { role: 'human', kind: 'message', text })
    const runId = `mock-run-${++nextId}`
    Object.assign(s, {
      closed: false, unread: false, activeRunId: runId, preview: text, updatedAt: message.createdAt,
      status: factory.plans[s.id]?.some(p => p.status === 'proposed') ? 'needs_approval' : 'none'
    })
    emit({ type: 'plan.session', session: s })
    const reply = 'I will incorporate that into the plan.'
    const updates: RunEvent[] = [
      { type: 'thinking', text: 'Checking the existing plan and your reply.' },
      { type: 'message', text: reply },
      { type: 'thinking', text: 'Preparing the next question or plan.' }
    ]
    for (let i = 1; i <= updates.length; i++) {
      setTimeout(() => {
        const events: RunEvent[] = [updates[i - 1]!]
        const offset = (factory.runEvents[runId] ??= []).length
        factory.runEvents[runId]!.push(...events)
        emit({ type: 'run.events', runId, offset, events })
      }, i * 400)
    }
    setTimeout(() => {
      if (f.grilling[s.id]) pmReply(s.id, text)
      else {
        postMessage(s.id, { role: 'pm', kind: 'message', text: reply }, { runId })
        Object.assign(s, { preview: reply, status: factory.plans[s.id]?.at(-1)?.status === 'proposed' ? 'needs_approval' : 'none' })
      }
      Object.assign(s, { activeRunId: null, unread: true, updatedAt: new Date().toISOString() })
      emit({ type: 'plan.session', session: s })
    }, 1800)
    return message
  },
  'GET /attention': () => f.attention()
}

// Answers one call as the service would, copied both ways as if over the wire
export async function mockReins<K extends ReinsEndpoint>(key: K, request?: ReinsRequest<K>): Promise<ReinsResponse<K>> {
  const handle = routes[key] as (request: ReinsRequest<K>) => ReinsResponse<K>
  return cloneMock(handle(cloneMock(request) as ReinsRequest<K>))
}
