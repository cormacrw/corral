import type { DeliveryReviewTaskRow } from '@corral/contracts'
import { isTaskDone } from '@corral/core'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { inboxKind, RESOLVED_KIND, type InboxItemKind } from '#layers/factory/app/utils/inbox-kinds'
import type { DeliveryInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxView'
import { deliveryReviewQuery } from '#layers/factory/app/queries/deliveries'
import { keys } from '#layers/factory/app/queries/keys'
import { deliveryStoppedLabel, plural } from '#layers/factory/app/utils/labels'

// What a delivery in the Inbox shows (design/inbox.md): its review, falling back on
// what the item itself carries while the review loads or if it can't.
export function useInboxDeliveryReview(props: { item: DeliveryInboxItem }) {
  const client = useQueryClient()
  const result = useQuery(computed(() => deliveryReviewQuery(props.item.parentId)))
  const review = computed(() => result.data.value ?? null)
  const loading = computed(() => result.isPending.value)
  const refresh = () => client.resetQueries({ queryKey: keys.deliveries.review(props.item.parentId), exact: true })

  // Before the review arrives, or if it can't, an item waiting on the human
  // already has its tasks, so owed checks can still be ticked
  const fromItem = computed<DeliveryReviewTaskRow[]>(() => props.item.type !== 'delivery_review'
    ? []
    : props.item.tasks.map(({ task, evidence, humanReview, humanChecks }) => ({
        id: task.id, ref: task.ref, title: task.title, kind: task.kind, merged: isTaskDone(task),
        prNumber: task.pr?.number ?? null, prUrl: task.pr?.url ?? null, integratedCommit: task.submission?.integrated ?? null,
        reviewedBy: null, criteria: task.acceptanceCriteria, criteriaMet: task.acceptanceCriteria.filter(c => c.met === true).length,
        criteriaTotal: task.acceptanceCriteria.length, evidence, humanReview, humanChecks
      })))
  const rows = computed(() => review.value?.tasks ?? fromItem.value)
  const merged = computed(() => rows.value.filter(r => r.merged).length)
  // Newest first. The item has them too, so Review works if the review can't load
  const rounds = computed(() => review.value?.rounds ?? (props.item.type === 'delivery_review' ? [...props.item.reviewRounds].reverse() : []))

  const canAct = computed(() => props.item.type !== 'delivery_activity' && !props.item.resolution)
  // The head the human is looking at. The item can update first, and approving
  // must not vouch for a head whose diff and gates never reached the screen.
  const viewedHead = computed(() => review.value?.headSha ?? (props.item.type === 'delivery_activity' ? null : props.item.headSha))

  const kind = computed<InboxItemKind>(() => {
    const { item } = props
    if (item.resolution) return RESOLVED_KIND
    if (item.type === 'delivery_conflict' && item.stopped) return { label: deliveryStoppedLabel(item.stopped.fix), icon: 'i-hugeicons-stop-circle', color: 'text-destructive' }
    if (item.type === 'delivery_conflict' && item.decision) return { label: 'Rebase decision', icon: 'i-hugeicons-help-circle', color: 'text-info' }
    return inboxKind(item)
  })

  const target = computed(() => review.value?.targetBranch ?? (props.item.type === 'delivery_conflict' ? props.item.targetBranch : null))
  // A note under the actions, because this one reaches the target branch
  const approvalNote = computed(() => {
    const name = target.value ?? 'the target branch'
    const moved = review.value?.targetMovedBy ?? 0
    if (review.value?.conflictPending) return `This task conflicts with ${name}. Approving sends the conflict to a developer, then runs CI and squash-merges.`
    return moved > 0
      ? `${name} has moved ${plural(moved, 'commit')}. Approving rebases onto it, runs CI and squash-merges.`
      : `Approving runs CI and squash-merges into ${name}.`
  })

  // Read-only moments are history, so what's changed since doesn't apply to them
  const feedback = computed(() => canAct.value ? review.value?.lastFeedback ?? null : null)
  const sinceUnavailable = computed(() => !!feedback.value && (!feedback.value.diffUrl || (feedback.value.truncated && feedback.value.files.length === 0)))

  return { result, review, loading, refresh, rows, merged, rounds, canAct, viewedHead, kind, approvalNote, feedback, sinceUnavailable }
}
export type InboxDeliveryReview = ReturnType<typeof useInboxDeliveryReview>
