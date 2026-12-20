import { errorText } from '@corral/core'
import type { DeliveryReviewActionInput, InboxActionInput } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { reactive } from 'vue'
import { useDraft } from '#layers/factory/app/composables/useDraft'
import type { InboxDeliveryReview } from '#layers/factory/app/features/inbox/composables/useInboxDeliveryReview'
import { actionOpensComposer, type InboxComposerContext } from '#layers/factory/app/features/inbox/composables/useInboxPanel'
import type { DeliveryInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxView'
import { ApiError } from '#layers/factory/app/queries/client'
import { reviewDelivery } from '#layers/factory/app/queries/deliveries'
import { holdsInbox } from '#layers/factory/app/queries/inbox'

type Action = InboxActionInput['action']

const MOVED = 'This task changed while you had it open. Check the refreshed review, then try again.'
const REFUSED: Record<string, string> = {
  delivery_review_changed: MOVED,
  delivery_pr_changed: 'The task\'s PR changed on GitHub or was closed. Check the refreshed review, then try again.',
  human_checks_unconfirmed: 'The human checks changed. Check the refreshed review, then approve.',
  delivery_decision_changed: 'This decision has already been answered, or it changed. Check the refreshed item.'
}

// What the human can do with a delivery in the Inbox: its owed checks, its actions
// and its composer. `gone`: the item left the Inbox while open, so nothing can be
// sent. `showTasks` opens the tab that lists what approving confirms.
export function useInboxDeliveryActions(
  props: { item: DeliveryInboxItem, gone?: boolean },
  { viewedHead }: Pick<InboxDeliveryReview, 'viewedHead'>,
  { showTasks, resolved }: { showTasks: () => void, resolved: () => void }
) {
  // Approving confirms every human check and flagged subtask the review shows
  // (D28). The item's tasks say what's owed, whether or not the review loaded.
  const owedTasks = computed(() => props.item.type === 'delivery_review' ? props.item.tasks : [])
  const owedChecks = computed(() => owedTasks.value.flatMap(t => t.task.acceptanceCriteria.filter(c => t.humanChecks.includes(c.id)).map(c => ({ id: c.id, text: c.text }))))
  const flaggedTasks = computed(() => owedTasks.value.filter(t => t.humanReview).map(t => t.task))
  const confirms = computed(() => [...owedChecks.value.map(c => c.text), ...flaggedTasks.value.map(t => `${t.ref} is marked for human review`)])

  const reviewing = useMutation({ ...reviewDelivery, ...holdsInbox })
  const action = ref<Action | null>(null)
  const refused = ref<string | null>(null)
  // A draft, so what was typed outlives the panel
  const draftKey = computed(() => `inbox:${props.item.id}`)
  const text = useDraft(draftKey)

  // Resolves false when not sent, so the composer keeps what was typed
  async function send(input: DeliveryReviewActionInput): Promise<boolean> {
    refused.value = null
    try {
      await reviewing.mutateAsync({ id: props.item.parentId, input })
      text.value = ''
      resolved()
      return true
    } catch (e) {
      const stale = e instanceof ApiError && e.status === 409
      const constraint = stale ? (e.body as { constraint?: string } | null)?.constraint : undefined
      refused.value = (constraint && REFUSED[constraint]) ?? (errorText(e))
      if (constraint === 'human_checks_unconfirmed') showTasks()
      return false
    }
  }

  // The server compares these with what the board owes now, so a check added or
  // reworded since this was read is refused, not confirmed unseen
  function approve() {
    return send({ action: 'approve', headSha: viewedHead.value!, confirmedCriteria: owedTasks.value.flatMap(t => t.humanChecks), confirmedTasks: flaggedTasks.value.map(t => t.id), shownChecks: owedChecks.value })
  }

  const actions = computed(() => {
    if (props.item.type === 'delivery_review') {
      return [
        { value: 'approve', label: 'Approve task', icon: 'i-hugeicons-tick-02' },
        { value: 'request_changes', label: 'Request changes', icon: 'i-hugeicons-comment-01' }
      ]
    }
    if (props.item.type !== 'delivery_conflict') return []
    return props.item.decision
      ? [{ value: 'clarify', label: 'Answer in your own words', icon: 'i-hugeicons-arrow-turn-backward' }]
      : [{ value: 'retry', label: 'Retry', icon: 'i-hugeicons-redo-02' }]
  })

  async function act(value: Action): Promise<boolean> {
    refused.value = null
    action.value = value
    if (actionOpensComposer(value)) return false
    const sent = value === 'approve' ? await approve() : await send({ action: 'rebase', headSha: viewedHead.value! })
    action.value = null
    return sent
  }
  // Only an action the human chose sends anything
  function submit(message: string) {
    if (action.value === 'clarify') return send({ action: 'decide', headSha: viewedHead.value!, text: message })
    if (action.value === 'request_changes') return send({ action: 'request_changes', headSha: viewedHead.value!, text: message })
    return Promise.resolve(false)
  }

  const ctx: InboxComposerContext = reactive({
    item: computed(() => props.item), taskLoading: false, taskLoadFailed: false, actions, action,
    resolveTo: 'ready' as const, text, draftKey,
    busy: computed(() => reviewing.isPending.value || !!props.gone),
    actionError: computed(() => props.gone ? MOVED : refused.value),
    placeholder: computed(() => action.value === 'clarify' ? 'Your answer' : 'What should change? It becomes a fix subtask'),
    submitLabel: computed(() => action.value === 'clarify' ? 'Send answer' : 'Request changes'),
    needsText: true,
    composerChosen: computed(() => action.value !== null && actionOpensComposer(action.value)),
    submit, act,
    setAction: (value: Action | null) => {
      action.value = value
      refused.value = null
    },
    // Closes the composer, and on a phone a draft alone would keep it open
    cancelAction: () => {
      action.value = null
      refused.value = null
      text.value = ''
    },
    setText: (value: string) => {
      text.value = value
    },
    setResolveTo: () => {}
  })

  return { ctx, confirms }
}
