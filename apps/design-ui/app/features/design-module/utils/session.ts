import type { DesignMessage, DesignSession, DesignSessionSummary, DesignTurn, PlanMessage } from '@corral/contracts'
import type { Tone } from '#layers/ui/app/lib/tone'

// One turn at a time (D41): the composer takes a reply only once the last
// turn has ended and its preview has rebuilt, so a message never lands on a
// branch the designer or the build is still using
export const composerDisabled = (session: Pick<DesignSessionSummary, 'status'>) => session.status !== 'idle'
// Stop is for the designer's work; a rebuild finishes on its own
export const canStop = (session: Pick<DesignSessionSummary, 'status'>) => session.status === 'queued' || session.status === 'running'

// The turn whose bundle the preview serves: the last one that built
export const previewTurnId = (session: Pick<DesignSession, 'preview'>) => session.preview?.turnId ?? null

// What a designer turn's rebuild indicator says
export type TurnBuildState
  = | { kind: 'rebuilding', commit: string | null }
    | { kind: 'built', commit: string | null, seconds: number | null, stories: number, inPreview: boolean }
    | { kind: 'failed', commit: string | null, error: string | null, log: string | null, showing: number | null }
export function turnBuild(turn: DesignTurn, session: Pick<DesignSession, 'preview'>): TurnBuildState | null {
  if (turn.status === 'rebuilding' || turn.build?.status === 'building') return { kind: 'rebuilding', commit: turn.commit }
  if (turn.build?.status === 'succeeded') return { kind: 'built', commit: turn.commit, seconds: turn.build.seconds, stories: turn.touched.length, inPreview: previewTurnId(session) === turn.id }
  if (turn.build?.status === 'failed') return { kind: 'failed', commit: turn.commit, error: turn.build.error, log: turn.build.log, showing: session.preview?.turn ?? null }
  return null
}

// The newest turn, when its rebuild failed: the preview pane warns that it
// still shows an earlier turn
export function failedLatest(session: Pick<DesignSession, 'turns'>): DesignTurn | null {
  const latest = session.turns.at(-1)
  return latest?.build?.status === 'failed' ? latest : null
}

// The turn in flight, whose transcript is live
export const activeTurn = (session: Pick<DesignSession, 'turns'>) => session.turns.find(t => t.status === 'queued' || t.status === 'running' || t.status === 'rebuilding') ?? null

// The conversation as Chat's PlanMessages draws it, one group per turn: the
// human's message, the designer's reply, then that turn's rebuild. A designer
// message has no Reins run, so it carries no runId (no Reins steps to load).
export interface TurnGroup { key: string, turn: DesignTurn | null, messages: PlanMessage[] }
export function turnGroups(session: Pick<DesignSession, 'messages' | 'turns' | 'live'>): TurnGroup[] {
  const turns = new Map(session.turns.map(t => [t.id, t]))
  const groups: TurnGroup[] = []
  for (const message of session.messages) {
    const last = groups.at(-1)
    const plan = asPlanMessage(message)
    if (last && message.turnId !== null && last.turn?.id === message.turnId) last.messages.push(plan)
    else groups.push({ key: message.turnId ?? message.id, turn: message.turnId ? turns.get(message.turnId) ?? null : null, messages: [plan] })
  }
  // The designer has finished while its preview rebuilds, but its reply is
  // only stored once the build ends: show what it last said meanwhile
  const rebuilding = groups.find(g => g.turn?.status === 'rebuilding')
  const said = [...session.live].reverse().find(e => e.type === 'message')
  if (rebuilding && said?.type === 'message' && !rebuilding.messages.some(m => m.role === 'pm')) {
    rebuilding.messages.push({
      id: `${rebuilding.turn!.id}:reply`, sessionId: rebuilding.messages[0]!.sessionId, role: 'pm', kind: 'message', text: said.text,
      recommendation: null, options: null, planId: null, runId: null, createdAt: rebuilding.turn!.startedAt
    } as PlanMessage)
  }
  return groups
}
function asPlanMessage(message: DesignMessage): PlanMessage {
  return {
    id: message.id, sessionId: message.sessionId, role: message.role === 'human' ? 'human' : 'pm',
    kind: message.role === 'human' ? 'message' : message.kind, text: message.text,
    recommendation: null, options: null, planId: null, runId: null, createdAt: message.createdAt
  } as PlanMessage
}

export interface SessionStatus { key: DesignSessionSummary['status'], label: string, color: Tone, icon: string, spin?: boolean }
export function sessionStatus(session: Pick<DesignSessionSummary, 'status' | 'designer'>): SessionStatus {
  if (session.status === 'running') return { key: 'running', label: `${session.designer} is working`, color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  if (session.status === 'rebuilding') return { key: 'rebuilding', label: 'Rebuilding', color: 'info', icon: 'i-hugeicons-loading-03', spin: true }
  if (session.status === 'queued') return { key: 'queued', label: 'Waiting', color: 'neutral', icon: 'i-hugeicons-clock-01' }
  return { key: 'idle', label: 'Open', color: 'neutral', icon: 'i-hugeicons-message-01' }
}

// Open sessions: not yet sent, or changed since they were sent
export const isOpenSession = (session: Pick<DesignSessionSummary, 'latestVersion' | 'changedSinceVersion'>) => !session.latestVersion || session.changedSinceVersion

// The chosen story in the preview, as `component/story`
export const storyKey = (story: { componentId: string, storyId: string }) => `${story.componentId}/${story.storyId}`
