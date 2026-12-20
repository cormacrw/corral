import { matchMutation, queryOptions, useQuery, useQueryClient } from '@tanstack/vue-query'
import type { QueryClient } from '@tanstack/vue-query'
import type { ActionableInboxItem, Inbox, InboxActionInput, InboxItem, Task } from '@corral/contracts'
import { computed, onScopeDispose, shallowRef } from 'vue'
import { api } from './api'
import { defineMutation, inboxWithRead, invalidateKeys, writeQuery, writeTaskResponse } from './dependencies'
import { keys } from './keys'

// Items another module adds to the Inbox: Reins' conversations waiting on you
// (D36). Factory's server lists only Factory's items, so the module brings
// its own, through its own API. Its plugin registers it before the Inbox is
// first fetched.
export interface InboxSource {
  // The item types it lists and reads
  types: readonly InboxItem['type'][]
  // Its items waiting on you
  items: () => Promise<ActionableInboxItem[]>
  read: (id: string) => Promise<unknown>
  // Clears the item's unread flag in the module's own cache, before the request
  markedRead?: (client: QueryClient, id: string) => void
  // Restores the module's own cache if marking read fails
  onReadError?: (client: QueryClient, id: string) => void
}
const sources: InboxSource[] = []
export function addInboxSource(source: InboxSource): () => void {
  sources.push(source)
  return () => {
    sources.splice(sources.indexOf(source), 1)
  }
}
const sourceOf = (type: InboxItem['type']) => sources.find(source => source.types.includes(type))

// Another module's items among Factory's: Needs you stays newest first by when
// each began waiting, and the count is still its length. An item both list
// (the server's own list, until it stops listing it) shows once.
function mergeInbox(inbox: Inbox, extra: ActionableInboxItem[]): Inbox {
  if (!extra.length) return inbox
  const ids = new Set(extra.map(item => item.id))
  const own = inbox.needsYou.filter(item => !ids.has(item.id))
  const needsYou = [...own, ...extra].sort((a, b) => b.at.localeCompare(a.at))
  return { ...inbox, needsYou, count: inbox.count - (inbox.needsYou.length - own.length) + extra.length }
}

// Everything that counts or lists the Inbox reads this one query, so the rail
// badge, the list and each project's share agree. A module whose API fails
// (or doesn't serve its items yet, a 404) lists nothing: the Inbox still
// shows Factory's.
async function fetchInbox(): Promise<Inbox> {
  const [inbox, ...extra] = await Promise.all([api.inbox.get(), ...sources.map(source => source.items().catch(() => []))])
  return mergeInbox(inbox, extra.flat())
}

export const inboxQuery = () => queryOptions({ queryKey: keys.inbox(), queryFn: fetchInbox })

export const actOnInboxItem = defineMutation<{ task: Task | null }, { taskId: string, input: InboxActionInput }>({
  mutationFn: ({ taskId, input }) => api.inbox.act(taskId, input),
  write: (client, { task }) => {
    if (task) writeTaskResponse(client, task)
  },
  // Awaited: the page moves on with the fresh list (moveToNext)
  invalidates: [keys.inbox()],
  refreshes: ({ task }) => task ? [] : [keys.tasks.lists()]
})

// Other modules and stored notices have their own read routes.
type ReadTarget = Pick<InboxItem, 'type' | 'id'>
function sendRead({ type, id }: ReadTarget): Promise<unknown> {
  const source = sourceOf(type)
  if (source) return source.read(id)
  if (type === 'pm_message') return api.pmMessages.read(id)
  if (type === 'release_notes') return api.deployments.read(id)
  if (type === 'plan_thread') return Promise.reject(new Error('Chat reads its conversations'))
  return api.inbox.read({ type, id })
}

// Reading is an acknowledgement, not a content change: the dot clears before
// the request and nothing refetches, so its echo event can't reorder a list.
// A failure refetches the Inbox to bring the dot back. Callers read by item,
// not by its flag, so that can't loop.
export const markRead = {
  mutationFn: sendRead,
  onMutate: ({ type, id }: ReadTarget, { client }: { client: QueryClient }) => {
    sourceOf(type)?.markedRead?.(client, id)
    writeQuery<Inbox>(client, keys.inbox(), inbox => inbox && inboxWithRead(inbox, id))
  },
  onError: (_error: Error, { type, id }: ReadTarget, _context: unknown, { client }: { client: QueryClient }) => {
    sourceOf(type)?.onReadError?.(client, id)
    return invalidateKeys(client, [keys.inbox()])
  }
}

export const dismissInboxItem = defineMutation<unknown, { type: 'pm_message' | 'release_notes', id: string }>({
  mutationFn: ({ type, id }) => type === 'pm_message' ? api.pmMessages.dismiss(id) : api.deployments.dismiss(id),
  invalidates: [keys.inbox()]
})

// Spread into a useMutation for an action that resolves the selected item
export const holdsInbox = { mutationKey: keys.inboxResolving() }

// The Inbox as the page shows it. While a holdsInbox mutation runs, the list
// stays as it was when it started: live events can remove the item or reorder
// its neighbours, and the selection would jump before the action finishes. A
// failure lets go; on success the page moves on with the fresh `data`, then
// calls `release`.
export function useHeldInbox() {
  const client = useQueryClient()
  const query = useQuery(inboxQuery())
  const held = shallowRef<Inbox | null>(null)
  let holder: number | null = null
  const release = () => {
    holder = null
    held.value = null
  }
  onScopeDispose(client.getMutationCache().subscribe((event) => {
    if (event.type !== 'updated' || !matchMutation(holdsInbox, event.mutation)) return
    if (event.action.type === 'pending') {
      holder = event.mutation.mutationId
      held.value = client.getQueryData<Inbox>(keys.inbox()) ?? null
    } else if (event.action.type === 'error' && event.mutation.mutationId === holder) release()
  }))
  return { ...query, inbox: computed(() => held.value ?? query.data.value ?? null), release }
}
