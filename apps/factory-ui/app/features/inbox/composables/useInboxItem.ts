import { errorText } from '@corral/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import type { InboxActionInput } from '@corral/contracts'
import { reactive } from 'vue'
import { clearDraftsExcept, useDraft } from '#layers/factory/app/composables/useDraft'
import { actionOpensComposer, type InboxPanelContext, type InboxPanelTab, type ResolveTo } from '#layers/factory/app/features/inbox/composables/useInboxPanel'
import { isDeliveryItem, isTaskItem, useInboxView, type DeliveryInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxView'
import { isOwnPane } from '#layers/factory/app/utils/inbox-kinds'
import { inboxActions } from '#layers/factory/app/features/inbox/utils/inbox-actions'
import { ApiError } from '#layers/factory/app/queries/client'
import { actOnInboxItem, holdsInbox } from '#layers/factory/app/queries/inbox'
import { keys } from '#layers/factory/app/queries/keys'
import { seededTaskQuery, taskEvidenceQuery, taskReviewsQuery } from '#layers/factory/app/queries/tasks'

const HUMAN_CHECKS_CHANGED = 'The human checks changed. Check the refreshed review, then approve.'

// The selected Inbox item's data and actions (design/inbox.md). Set up once per
// selection: the page remounts with it, leaving no draft or error behind.
export function useInboxItem() {
  const toast = useToast()
  const device = useDevice()
  const flyout = useTaskFlyout()
  const { list, inbox, selected, selectedId, toggleTask, moveToNext } = useInboxView()

  const client = useQueryClient()
  const acting = useMutation({ ...actOnInboxItem, ...holdsInbox })
  const action = ref<InboxActionInput['action'] | null>(null)
  const resolveTo = ref<ResolveTo>('ready')
  // One draft at a time: switching items clears it, leaving and coming back doesn't
  const draftKey = `inbox:${selectedId.value}`
  clearDraftsExcept('inbox:', draftKey)
  const text = useDraft(draftKey)
  const busy = ref(false)
  const panelView = ref<{ send: () => Promise<boolean> } | null>(null)
  let quickActionPending = false
  const failedAction = ref<string | null>(null)
  const tab = ref<InboxPanelTab>('overview')

  // The key ties the task to the selection, so nothing of the last item shows
  const taskRef = computed(() => isTaskItem(selected.value) ? selected.value.taskRef : null)
  const taskResult = useQuery(computed(() => ({ ...seededTaskQuery(client, taskRef.value ?? ''), enabled: taskRef.value !== null })))
  const task = computed(() => taskResult.data.value ?? null)
  // Human reviews show evidence, and another item's Criteria tab shows new files
  const address = computed(() => isTaskItem(selected.value) && (selected.value.type === 'human_review' || selected.value.newArtifacts?.length) && task.value ? { slug: selected.value.project.slug, number: task.value.number, ref: task.value.ref } : null)
  const evidenceOptions = computed(() => ({ ...taskEvidenceQuery(address.value ?? { slug: '', number: 0, ref: '' }), enabled: address.value !== null }))
  const reviewsOptions = computed(() => ({ ...taskReviewsQuery(address.value ?? { slug: '', number: 0, ref: '' }), enabled: address.value !== null && selected.value?.type === 'human_review' }))
  const evidenceResult = useQuery(evidenceOptions)
  const reviewsResult = useQuery(reviewsOptions)
  const evidence = computed(() => evidenceResult.data.value ?? [])
  const reviews = computed(() => reviewsResult.data.value ?? [])
  const isSpike = computed(() => task.value?.type === 'spike')
  const taskLoading = computed(() => taskRef.value !== null && taskResult.isPending.value)
  // Stays until a fetch settles it, whatever refetches meanwhile. A query with
  // data keeps showing it through a failed refetch.
  const taskLoadFailed = computed(() => taskRef.value !== null && taskResult.isError.value && !task.value)
  // Approval needs the task for the human checks it confirms. The other actions don't.
  const approveBlocked = computed(() => taskLoadFailed.value && action.value === 'approve')
  const alreadyResolved = computed(() => selected.value !== null && selected.value.type !== 'activity' && !inbox.value?.needsYou.some(i => i.id === selected.value!.id))
  function retryTask() {
    failedAction.value = null
    // Back to pending, for the loading state and a fresh failure
    if (taskRef.value) void client.resetQueries({ queryKey: keys.tasks.detail(taskRef.value), exact: true })
  }

  const actions = computed(() => selected.value ? inboxActions(selected.value.type, task.value, taskLoading.value ? 'loading' : taskLoadFailed.value ? 'failed' : null) : [])
  // Reset when the item or its type changes, including when its task loads. The
  // composer replies until an action is picked; failures open on Retry and phone questions on Answer.
  const defaultAction = () => selected.value?.type === 'failed' ? 'resolve' : device.isMobile.value && selected.value?.type === 'question' ? 'clarify' : null
  watch([() => selected.value?.id, () => selected.value?.type, () => task.value?.type], () => {
    action.value = defaultAction()
  }, { immediate: true })
  const needsText = computed(() => action.value === 'request_changes' || action.value === 'clarify')
  const placeholder = computed(() => {
    switch (action.value) {
      case 'request_changes': return `What should ${task.value?.developer?.name ?? 'the developer'} change?`
      case 'clarify': return 'Your answer or guidance for the developer'
      case 'delete': return 'Reason for deleting (optional)'
      default: return 'Optional note'
    }
  })
  const submitLabel = computed(() => action.value ? (actions.value.find(a => a.value === action.value)?.label ?? 'Send') : '')

  // A delivery item can leave the list while it's open: its head moved, or someone
  // else acted. Stay on it, with what the human typed, until they move on.
  const openedDelivery = shallowRef<DeliveryInboxItem | null>(null)
  watch(selected, (item) => {
    if (isDeliveryItem(item)) openedDelivery.value = item
  }, { immediate: true })
  const deliveryItem = computed(() => isDeliveryItem(selected.value) ? selected.value : openedDelivery.value?.id === selectedId.value ? openedDelivery.value : null)
  const deliveryGone = computed(() => deliveryItem.value !== null && !isDeliveryItem(selected.value))

  function actionInput(message: string): InboxActionInput {
    switch (action.value) {
      case 'clarify':
      case 'request_changes': return { action: action.value, text: message }
      case 'resolve': return { action: 'resolve', to: resolveTo.value, ...(message && { text: message }) }
      case 'delete': return { action: 'delete', ...(message && { text: message }) }
      case 'send_back':
      case 'retry': return { action: action.value }
      // Approving confirms the human checks on screen (D28): the server refuses
      // when they aren't the task's current ones
      default: return { action: 'approve', text: message, ...(task.value && { shownChecks: task.value.acceptanceCriteria.filter(c => c.checkedByHuman).map(c => ({ id: c.id, text: c.text })) }) }
    }
  }

  // Resolves false when not sent, so the composer keeps its images
  async function submit(message: string): Promise<boolean> {
    // Only actions send: a comment belongs on the task
    if (!isTaskItem(selected.value) || isOwnPane(selected.value) || !action.value) return false
    if (taskLoading.value || approveBlocked.value) return false
    const actedOn = selected.value
    busy.value = true
    failedAction.value = null
    try {
      const description = action.value === 'approve' && isSpike.value ? 'You accepted the findings' : submitLabel.value
      await acting.mutateAsync({ taskId: actedOn.taskId, input: actionInput(message) })
      toast.add({ title: 'Done', description, color: 'success' })
      // A send finishing for an older selection leaves the new one alone
      if (selectedId.value !== actedOn.id) return true
      text.value = ''
      if (list.data.value?.needsYou.some(i => i.id === actedOn.id)) {
        action.value = defaultAction()
        list.release()
      } else await moveToNext()
      return true
    } catch (e) {
      // A check was added or reworded while the item was open: show the current ones
      const checksChanged = e instanceof ApiError && e.status === 409 && (e.body as { constraint?: string } | null)?.constraint === 'human_checks_unconfirmed'
      if (checksChanged) void client.invalidateQueries({ queryKey: keys.tasks.detail(actedOn.taskRef), exact: true })
      if (selectedId.value === actedOn.id) {
        failedAction.value = checksChanged ? HUMAN_CHECKS_CHANGED : errorText(e)
        if (checksChanged) tab.value = 'criteria'
      }
      return false
    } finally {
      if (selectedId.value === actedOn.id) busy.value = false
    }
  }

  // One click: an action sent from the panel. If it wasn't, the composer goes
  // back to how the item opened, with the draft kept.
  async function act(value: InboxActionInput['action']) {
    if (busy.value || quickActionPending) return false
    failedAction.value = null
    action.value = value
    if (actionOpensComposer(value)) return false
    const actedOn = selectedId.value
    quickActionPending = true
    try {
      const sent = await panelView.value?.send() ?? false
      if (!sent && selectedId.value === actedOn) action.value = defaultAction()
      return sent
    } finally {
      quickActionPending = false
    }
  }

  const ctx = reactive({
    item: computed(() => selected.value as InboxPanelContext['item']),
    task, evidence, reviews, alreadyResolved, taskLoading, taskLoadFailed,
    evidenceLoading: computed(() => address.value !== null && evidenceResult.isPending.value),
    actions, action, resolveTo, text, draftKey, busy, actionError: failedAction, placeholder, submitLabel, needsText, tab,
    composerChosen: computed(() => action.value !== null && actionOpensComposer(action.value)),
    taskOpen: computed(() => flyout.ref.value !== null),
    submit, act, retryTask, toggleTask,
    setAction: (value: InboxActionInput['action'] | null) => {
      action.value = value
      failedAction.value = null
    },
    // Back to how the item opened. An item that opens on an action can still be
    // cancelled out of it, so a phone question's Cancel closes its composer.
    cancelAction: () => {
      action.value = action.value === defaultAction() ? null : defaultAction()
      failedAction.value = null
    },
    setText: (value: string) => {
      text.value = value
    },
    setResolveTo: (value: ResolveTo) => {
      resolveTo.value = value
    },
    setTab: (value: InboxPanelTab) => {
      tab.value = value
    }
  }) as InboxPanelContext

  return { ctx, panelView, deliveryItem, deliveryGone }
}
