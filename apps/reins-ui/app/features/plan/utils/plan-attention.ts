import type { PlanSession } from '@corral/contracts'

export const PLAN_STATUS_BADGE = {
  needs_approval: { label: 'Needs approval', color: 'primary' },
  question: { label: 'Question', color: 'info' },
  failed: { label: 'Failed turn', color: 'error' }
} as const

const UNREAD = { label: 'Unread reply', color: 'info' } as const

export function planAttention(session: Pick<PlanSession, 'status' | 'unread' | 'closed'>) {
  if (session.closed) return null
  if (session.status !== 'none') return PLAN_STATUS_BADGE[session.status]
  return session.unread ? UNREAD : null
}

export function waitingThreads(sessions: PlanSession[]) {
  return sessions.filter(s => planAttention(s) !== null)
}

// The left nav's order: the saved tabs, then waiting threads without one
export function planNavOrder(tabs: string[], sessions: PlanSession[]): string[] {
  const saved = new Set(tabs)
  return [...tabs, ...waitingThreads(sessions).filter(s => !saved.has(s.id)).map(s => s.id)]
}
