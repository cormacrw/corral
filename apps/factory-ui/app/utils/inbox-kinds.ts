import type { InboxItem } from '@corral/contracts'
import type { Tone } from '#layers/ui/app/lib/tone'

// What each kind of Inbox item is (design/inbox.md), in one place: the word
// before its subject in the list, its badge, the line above its subject in
// its pane, and which pane shows it. A new kind is one entry here.

// What an item is, for the line above its subject
export interface InboxItemKind {
  label: string
  icon: string
  color: string
}

// Which pane shows the item. Task items share the task panel; the rest have
// panes of their own.
type InboxPane = 'task' | 'delivery' | 'notice' | 'runner_update'

interface KindEntry {
  // Before the subject in the list; empty when the subject says it already
  prefix: string
  badge: { label: string, color: Tone }
  kind: InboxItemKind
  pane: InboxPane
}

export const RESOLVED_KIND: InboxItemKind = { label: 'Resolved', icon: 'i-hugeicons-checkmark-circle-02', color: 'text-success' }

const ACTIVITY: InboxItemKind = { label: 'Activity', icon: 'i-hugeicons-pulse-01', color: 'text-muted-foreground' }

const KINDS: Record<InboxItem['type'], KindEntry> = {
  human_review: { prefix: 'Task Review', badge: { label: 'Human review', color: 'warning' }, kind: { label: 'Human review', icon: 'i-hugeicons-git-pull-request', color: 'text-brand' }, pane: 'task' },
  question: { prefix: 'Question', badge: { label: 'Question', color: 'info' }, kind: { label: 'Question', icon: 'i-hugeicons-help-circle', color: 'text-info' }, pane: 'task' },
  blocked: { prefix: 'Blocked', badge: { label: 'Blocked', color: 'error' }, kind: { label: 'Blocked', icon: 'i-hugeicons-pause-circle', color: 'text-warning' }, pane: 'task' },
  failed: { prefix: 'Failed', badge: { label: 'Failed', color: 'error' }, kind: { label: 'Failed', icon: 'i-hugeicons-cancel-circle', color: 'text-destructive' }, pane: 'task' },
  stopped: { prefix: 'Stopped', badge: { label: 'Stopped', color: 'warning' }, kind: { label: 'Stopped', icon: 'i-hugeicons-stop-circle', color: 'text-warning' }, pane: 'task' },
  activity: { prefix: 'Activity', badge: { label: 'Activity', color: 'neutral' }, kind: ACTIVITY, pane: 'task' },
  delivery_review: { prefix: 'Task Review', badge: { label: 'Task\'s PR', color: 'warning' }, kind: { label: 'Task review', icon: 'i-hugeicons-git-pull-request', color: 'text-brand' }, pane: 'delivery' },
  delivery_conflict: { prefix: 'Conflict', badge: { label: 'Task conflict', color: 'error' }, kind: { label: 'Task conflict', icon: 'i-hugeicons-git-merge', color: 'text-destructive' }, pane: 'delivery' },
  delivery_activity: { prefix: 'Activity', badge: { label: 'Task\'s PR', color: 'neutral' }, kind: { label: 'Task\'s PR', icon: 'i-hugeicons-pulse-01', color: 'text-muted-foreground' }, pane: 'delivery' },
  pm_message: { prefix: 'Message', badge: { label: 'Message', color: 'info' }, kind: { label: 'Message', icon: 'i-hugeicons-mail-01', color: 'text-info' }, pane: 'notice' },
  release_notes: { prefix: '', badge: { label: 'Release notes', color: 'neutral' }, kind: ACTIVITY, pane: 'notice' },
  runner_update: { prefix: 'Runner Update', badge: { label: 'Runner', color: 'error' }, kind: ACTIVITY, pane: 'runner_update' }
}

type KindOf = Pick<InboxItem, 'type'>
export const inboxPrefix = (item: KindOf) => KINDS[item.type].prefix
export const inboxKind = (item: KindOf) => KINDS[item.type].kind
const inboxPane = (item: KindOf) => KINDS[item.type].pane
export const isOwnPane = (item: KindOf | null) => item !== null && inboxPane(item) !== 'task'
// Notice panes send their own read receipts.
export const readsOnOpen = (item: KindOf) => inboxPane(item) !== 'notice'

export const inboxBadge = (item: KindOf) => KINDS[item.type].badge
