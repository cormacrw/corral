// What the Inbox's list and its selected item share (design/inbox.md):
// pages/inbox.vue provides it, so it lasts across selections, and
// pages/inbox/[itemId].vue, which remounts per item, reads it.
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import type { DeliveryActivityItem, DeliveryConflictItem, DeliveryReviewItem, InboxItem, PlanThreadItem, TaskInboxItem } from '@corral/contracts'
import { inject, provide, readonly, type InjectionKey } from 'vue'
import { markRead, useHeldInbox } from '#layers/factory/app/queries/inbox'
import { taskQuery } from '#layers/factory/app/queries/tasks'
import { isOwnPane, readsOnOpen } from '#layers/factory/app/utils/inbox-kinds'
import { useInboxThreads } from '#layers/factory/app/features/inbox/composables/useInboxThreads'
import { inboxPath } from '#layers/factory/app/utils/routes'

export type DeliveryInboxItem = DeliveryReviewItem | DeliveryConflictItem | DeliveryActivityItem
export const isDeliveryItem = (item: InboxItem | null): item is DeliveryInboxItem => item?.type === 'delivery_review' || item?.type === 'delivery_conflict' || item?.type === 'delivery_activity'
export const isTaskItem = (item: InboxItem | null): item is TaskInboxItem => item?.taskId != null

const PREFETCH_LIMIT_MS = 1000
export const AGENTS_MAY_BE_WORKING = 'Agents may still be working.'

function createInboxView() {
  const route = useRoute()
  const router = useRouter()
  const flyout = useTaskFlyout()
  const device = useDevice()
  // Reins' conversations, when Reins is there to show them
  const deletes = useInboxThreads().value?.useDelete() ?? { pending: readonly(ref<string[]>([])), remove: () => {} }
  const client = useQueryClient()
  const list = useHeldInbox()
  const inbox = list.inbox
  // A failed refetch keeps the list it has
  const error = computed(() => inbox.value ? null : list.error.value?.message ?? null)
  const tab = ref<'needsYou' | 'resolved'>('needsYou')
  const search = ref('')

  const isHidden = (item: InboxItem) => deletes.pending.value.includes(item.id)
  // What each tab lists (D11): the server's lists, decisions and messages first. The server's
  // informational items (its activity list) have no place in the Inbox (D33).
  const tabs = computed<Record<'needsYou' | 'resolved', InboxItem[]>>(() => ({ needsYou: inbox.value?.needsYou ?? [], resolved: inbox.value?.resolved ?? [] }))
  // In the server's order (newest first, D11), less threads waiting out their Undo
  const items = computed<InboxItem[]>(() => tabs.value[tab.value].filter(i => !isHidden(i)).filter(i => !search.value || `${i.taskRef ?? ''} ${i.subject} ${i.preview}`.toLowerCase().includes(search.value.toLowerCase())))
  const count = computed(() => (inbox.value?.count ?? 0) - tabs.value.needsYou.filter(isHidden).length)
  const tabItems = computed(() => [
    { label: 'Inbox', value: 'needsYou', icon: 'i-hugeicons-inbox', count: count.value },
    { label: 'Resolved', value: 'resolved', icon: 'i-hugeicons-checkmark-circle-02', count: tabs.value.resolved.length }
  ])
  const emptyText = computed(() => {
    if (search.value) return 'Nothing matches your search.'
    if (tab.value === 'resolved') return 'Nothing resolved yet.'
    return `Your Inbox is clear. ${AGENTS_MAY_BE_WORKING}`
  })
  const selectedId = computed(() => typeof route.params.itemId === 'string' ? route.params.itemId : null)
  // Leaving during an action hands the list to the new selection
  watch(selectedId, list.release)
  // A thread leaves Needs you once it's answered (D11), while
  // the PM's turn is still running. Keep its conversation open so the turn
  // streams in, until another item is picked.
  const openThread = shallowRef<PlanThreadItem | null>(null)
  watch(() => inbox.value?.needsYou.find(i => i.id === selectedId.value), (item) => {
    if (item?.type === 'plan_thread') openThread.value = item
  }, { immediate: true })
  const selected = computed<InboxItem | null>(() => {
    if (!inbox.value || !selectedId.value) return null
    return [...inbox.value.needsYou, ...inbox.value.resolved].find(i => i.id === selectedId.value)
      ?? (openThread.value?.id === selectedId.value ? { ...openThread.value, unread: false } : null)
  })

  // Opening an item reads it, as in email, unless its pane reads it. By ID,
  // not the flag: a failed read restores the flag and must not try again in a loop.
  const read = useMutation(markRead)
  watch(() => selected.value && `${selected.value.type}:${selected.value.id}`, () => {
    const item = selected.value
    if (item?.unread && readsOnOpen(item)) read.mutate({ type: item.type, id: item.id })
  }, { immediate: true })

  watch(() => selected.value?.id, async (_, previous) => {
    const item = selected.value
    // Opened from a link, the list shows the tab holding it. Only on arrival: a
    // decision that goes quiet while open doesn't move the list.
    if (item && !previous && !tabs.value[tab.value].some(i => i.id === item.id)) {
      if (tabs.value.resolved.some(i => i.id === item.id)) tab.value = 'resolved'
    }
    // A selection with nothing to show (e.g. the last item was just resolved).
    // Plain /inbox?task= has no selection to lose: its dock is a shared link.
    if (!item) {
      if (selectedId.value || previous) void flyout.close()
    } else if (isOwnPane(item)) {
      if (flyout.ref.value || flyout.delivery.value) await flyout.close()
    }
  }, { immediate: true })
  function toggleTask() {
    if (flyout.ref.value) flyout.close()
    else if (selected.value?.taskRef) flyout.open(selected.value.taskRef, { replace: true })
  }

  // An item opens with the task flyout closed, whatever the last one had open.
  function itemRoute(item: InboxItem | undefined) {
    return { path: inboxPath(item?.id), query: {} }
  }
  // Resolving moves to the item at the same position, or to the empty state when
  // that was the last one. The held list still has the old position.
  async function moveToNext() {
    const position = items.value.findIndex(i => i.id === selectedId.value)
    const remaining = (list.data.value?.needsYou ?? []).filter(i => !isHidden(i))
    const next = remaining[Math.min(Math.max(position, 0), remaining.length - 1)]
    // Arrive with its task, so the panes never show a skeleton, but don't let a
    // slow or failing task hold up the move
    const leaving = selectedId.value
    if (next?.taskRef) await Promise.race([client.prefetchQuery(taskQuery(next.taskRef)), new Promise(resolve => setTimeout(resolve, PREFETCH_LIMIT_MS))])
    // Picked another item or left meanwhile: that selection stands
    if (selectedId.value !== leaving) return
    await router.replace(itemRoute(next))
    list.release()
  }
  // Delete thread, from its bottom bar: no confirmation, Undo instead.
  // Deleting the selected thread moves on to the next item, as resolving does.
  async function deleteThread(item: PlanThreadItem) {
    const position = items.value.findIndex(i => i.id === item.id)
    deletes.remove(item.sessionId)
    if (selectedId.value !== item.id) return
    if (openThread.value?.id === item.id) openThread.value = null
    await flyout.close()
    // Moving on opens the next decision, never an update that it would mark read
    const remaining = tab.value === 'needsYou' ? items.value : []
    const next = remaining[Math.min(Math.max(position, 0), remaining.length - 1)]
    await router.replace(itemRoute(next))
  }

  // On a phone the shell's header names the item and where it sits in the list.
  // Set here because the next item mounts before the last one unmounts.
  const mobileHeader = useMobileHeader()
  watchEffect(() => {
    if (!device.isMobile.value || !selectedId.value) {
      mobileHeader.value = null
      return
    }
    const decisions = tabs.value.needsYou
    const position = decisions.findIndex(i => i.id === selectedId.value)
    mobileHeader.value = {
      title: isOwnPane(selected.value) ? selected.value!.subject : selected.value?.taskRef ?? '',
      eyebrow: position >= 0 ? `Inbox · ${position + 1} of ${decisions.length}` : 'Inbox'
    }
  })
  onBeforeUnmount(() => {
    mobileHeader.value = null
  })

  return { list, inbox, error, tab, tabItems, search, items, count, emptyText, selectedId, selected, toggleTask, itemRoute, moveToNext, deleteThread }
}

const INBOX_VIEW: InjectionKey<ReturnType<typeof createInboxView>> = Symbol('inbox-view')

export function provideInboxView() {
  const view = createInboxView()
  provide(INBOX_VIEW, view)
  return view
}

export function useInboxView() {
  const view = inject(INBOX_VIEW)
  if (!view) throw new Error('useInboxView needs pages/inbox.vue above it')
  return view
}
