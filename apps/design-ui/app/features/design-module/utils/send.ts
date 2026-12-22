import type { DesignSession, DesignSessionSummary } from '@corral/contracts'

// Send to Factory (D41 Handoff): freeze the preview the session serves now
// as its next version and open a Plan session to build it.

// The number the next send freezes
export const nextVersion = (session: Pick<DesignSessionSummary, 'latestVersion'>) => (session.latestVersion?.number ?? 0) + 1

// Primary "Send to Factory" until sent, then "Send v<N+1> to Factory"
export const sendLabel = (session: Pick<DesignSessionSummary, 'latestVersion'>) =>
  session.latestVersion ? `Send v${nextVersion(session)} to Factory` : 'Send to Factory'

// Why the version can't be frozen now. The same rules as the server's
// (apps/design-svc/src/versions.ts `blocked`), so the dialog says why before
// the request does: the newest turn is still working or rebuilding, no turn
// has built, or the newest finished build failed.
export type SendBlockedReason = 'turn_running' | 'preview_rebuilding' | 'no_preview' | 'build_failed' | 'nothing_changed'
export function sendBlocked(session: Pick<DesignSession, 'status' | 'turns' | 'preview' | 'stories'>): SendBlockedReason | null {
  const active = session.turns.find(t => t.status === 'queued' || t.status === 'running' || t.status === 'rebuilding')
  if (active?.status === 'rebuilding' || (!active && session.status === 'rebuilding')) return 'preview_rebuilding'
  if (active || session.status === 'queued' || session.status === 'running') return 'turn_running'
  if (!session.preview || !session.turns.some(t => t.status === 'built')) return 'no_preview'
  const lastFinished = session.turns.findLast(t => t.status === 'built' || t.status === 'build_failed')
  if (lastFinished?.status === 'build_failed') return 'build_failed'
  if (!session.stories.length) return 'nothing_changed'
  return null
}

export function blockedText(reason: SendBlockedReason, designer: string): string {
  switch (reason) {
    case 'turn_running': return `${designer} is still on a turn. Send once it ends and the preview has rebuilt.`
    case 'preview_rebuilding': return 'The preview is rebuilding. Send once it has built, so the version matches the branch.'
    case 'no_preview': return 'There is no preview to freeze yet. Send once a turn has built.'
    case 'build_failed': return `The last turn's preview didn't build, so the version would not match the branch. Ask ${designer} for a fix first.`
    case 'nothing_changed': return 'The preview adds or changes no story, so there is nothing to build.'
  }
}

// What the version covers: the touched stories grouped by component, by stable id
export interface Coverage { componentId: string, title: string, stories: { id: string, title: string, change: 'added' | 'changed' }[] }
export function coverage(session: Pick<DesignSession, 'stories'>): Coverage[] {
  const out: Coverage[] = []
  for (const s of session.stories) {
    let entry = out.find(c => c.componentId === s.componentId)
    if (!entry) out.push(entry = { componentId: s.componentId, title: s.componentTitle, stories: [] })
    entry.stories.push({ id: s.storyId, title: s.story.title, change: s.change })
  }
  return out
}
