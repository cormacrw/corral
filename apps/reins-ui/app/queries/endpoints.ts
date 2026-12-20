import type { PlanThreadItem, Plan, RunEvent, PlanMessage, PlanSession, PlanSessionDetail, PmActionDecision } from '@corral/contracts'
import type { AgentRuntime, PlanApprovalTarget } from '@corral/core'

// Reins' endpoints under /api/reins (docs/reins.md §2): what each takes and
// returns. The conversations are Factory's Plan sessions as they were, so
// the types are the same ones. Errors are `{ error: { code } }`, as Factory's are.

interface StartConversation {
  // Chosen here, so the thread shows before the server has it
  id?: string
  projectId: string | null
  text: string
  taskRef?: string
  runtime?: AgentRuntime
  model?: string | null
}

export interface ReinsEndpoints {
  'GET /sessions': { request: undefined, response: PlanSession[] }
  'POST /sessions': { request: { body: StartConversation }, response: PlanSessionDetail }
  'PATCH /sessions/:id': { request: { params: { id: string }, body: { model: string | null } }, response: PlanSession }
  'GET /sessions/:id': { request: { params: { id: string } }, response: PlanSessionDetail }
  'POST /sessions/:id/messages': { request: { params: { id: string }, body: { text: string, taskRef?: string } }, response: PlanMessage }
  // A confirm card's answer (D30)
  'POST /sessions/:id/actions/:actionId': { request: { params: { id: string, actionId: string }, body: { decision: PmActionDecision } }, response: PlanMessage }
  'POST /sessions/:id/close': { request: { params: { id: string } }, response: PlanSession }
  'POST /sessions/:id/read': { request: { params: { id: string } }, response: PlanSession }
  // A proposed plan is Factory's; Reins approves it on the human's behalf
  'POST /plans/:id/approve': { request: { params: { id: string }, body: { to: PlanApprovalTarget } }, response: Plan }
  // A turn's steps: a message's runId or a conversation's activeRunId
  'GET /turns/:id/transcript': { request: { params: { id: string } }, response: RunEvent[] }
  // Conversations waiting on the human, as the Inbox lists them
  'GET /attention': { request: undefined, response: PlanThreadItem[] }
}
export type ReinsEndpoint = keyof ReinsEndpoints
export type ReinsRequest<K extends ReinsEndpoint> = ReinsEndpoints[K]['request']
export type ReinsResponse<K extends ReinsEndpoint> = ReinsEndpoints[K]['response']
