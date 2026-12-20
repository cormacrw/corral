<script setup lang="ts">
import { deliveryPath } from '#layers/factory/app/utils/routes'
import { useInboxDeliveryActions } from '#layers/factory/app/features/inbox/composables/useInboxDeliveryActions'
import { useInboxDeliveryReview } from '#layers/factory/app/features/inbox/composables/useInboxDeliveryReview'
import type { DeliveryInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxView'
import InboxDeliveryDiff from '#layers/factory/app/features/inbox/components/InboxDeliveryDiff.vue'
import InboxDeliveryVerdict from '#layers/factory/app/features/inbox/components/InboxDeliveryVerdict.vue'
import InboxItemSummary from '#layers/factory/app/features/inbox/components/InboxItemSummary.vue'
import InboxPanelLayout from '#layers/factory/app/features/inbox/components/InboxPanelLayout.vue'
import { FOR_INFORMATION, shownTab } from '#layers/factory/app/features/inbox/composables/useInboxPanel'
import InboxPrDescription from '#layers/factory/app/features/inbox/components/InboxPrDescription.vue'

// A delivery in the Inbox, Option D (design/inbox.md): what's needed to decide up
// front, then tabs. A delivery PR waiting on the human, what stopped a delivery, and
// every read-only moment share this layout. On a phone (design/mobile.md) the
// actions and the composer move to the bottom bar.
type Tab = 'overview' | 'tasks' | 'review' | 'pr' | 'diff' | 'message'
// `gone`: the item left the Inbox while open, so the panel stays on what the
// human was reading and nothing can be sent
const props = defineProps<{ item: DeliveryInboxItem, mobile?: boolean, gone?: boolean }>()
const emit = defineEmits<{ resolved: [] }>()

const r = useInboxDeliveryReview(props)
const { review, loading, rows, merged, rounds, canAct, feedback } = r
const requestedAt = computed(() => review.value?.lastFeedback?.at ?? (props.item.type === 'delivery_review' ? props.item.since?.at : null) ?? null)
const tab = ref<Tab>('overview')
const { ctx, confirmedCriteria, confirmedTasks, obligations, confirmed } = useInboxDeliveryActions(props, r, {
  showTasks: () => {
    tab.value = 'tasks'
  },
  resolved: () => emit('resolved')
})

const diffView = ref<'since' | 'whole'>('whole')
function seeChanges() {
  diffView.value = 'since'
  tab.value = 'diff'
}

const prLabel = computed(() => review.value?.pr ? `Task's PR #${review.value.pr.number}` : 'Task\'s PR')
const tabs = computed(() => {
  const pr = review.value?.pr
  return [
    { label: 'Overview', value: 'overview' },
    ...(rows.value.length || loading.value ? [{ label: rows.value.length ? `Tasks ${merged.value}/${rows.value.length}` : 'Tasks', value: 'tasks' }] : []),
    ...(rounds.value.length || props.item.type === 'delivery_review' || loading.value ? [{ label: 'Review', value: 'review' }] : []),
    ...(pr || loading.value ? [{ label: 'PR description', value: 'pr' }, { label: pr ? `Code diff ${pr.totalFiles}` : 'Code diff', value: 'diff' }] : []),
    { label: 'Message', value: 'message' }
  ]
})
const openTab = computed(() => shownTab(tabs.value, tab.value))
const skeleton = computed(() => loading.value && (['pr', 'diff'].includes(openTab.value)
  || (openTab.value === 'overview' && props.item.type !== 'delivery_conflict')
  || (openTab.value === 'tasks' && !rows.value.length)
  || (openTab.value === 'review' && !rounds.value.length)))
</script>

<template>
  <InboxPanelLayout
    as="section"
    aria-label="Task review"
    data-testid="inbox-delivery-panel"
    :item="item"
    :kind="r.kind.value"
    :title-to="deliveryPath(item.parentId)"
    :tabs="tabs"
    :open-tab="openTab"
    :mobile="mobile"
    body-class="min-w-0 overflow-x-hidden"
    @select="tab = $event as Tab"
  >
    <template #header>
      <InboxItemSummary
        :key="item.id"
        :item="item"
      />
      <InboxDeliveryVerdict
        v-if="item.type === 'delivery_review'"
        :item="item"
        :r="r"
      />
      <div
        v-if="!canAct || item.prUrl"
        class="flex flex-wrap items-center justify-between gap-2"
      >
        <p
          v-if="!canAct"
          class="text-sm text-muted-foreground"
          data-testid="inbox-read-only"
        >
          {{ item.resolution ?? FOR_INFORMATION }}
        </p>
        <AppButton
          v-if="item.prUrl"
          :to="item.prUrl"
          target="_blank"
          :label="prLabel"
          icon="i-hugeicons-git-pull-request"
          trailing-icon="i-hugeicons-arrow-up-right-01"
          color="neutral"
          variant="outline"
          size="sm"
        />
      </div>
      <!-- On a wide screen this sits with the actions at the bottom -->
      <p
        v-if="mobile && canAct && item.type === 'delivery_review'"
        class="text-xs text-muted-foreground"
        data-testid="inbox-delivery-approving"
      >
        {{ r.approvalNote.value }}
      </p>
    </template>

    <div
      v-if="skeleton"
      class="flex flex-col gap-3"
      data-testid="inbox-delivery-loading"
    >
      <UiSkeleton class="h-5 w-72 max-w-full" />
      <UiSkeleton class="h-32 w-full" />
    </div>
    <div
      v-else-if="openTab === 'overview'"
      class="flex min-w-0 flex-col gap-4"
    >
      <AppLoadError
        v-if="r.result.isError.value && !review"
        title="Couldn't load this task's review"
        :description="r.result.error.value?.message"
        :retry="r.refresh"
        data-testid="inbox-delivery-error"
      />
      <InboxDeliveryOverview
        :item="item"
        :review="review"
        :rows="rows"
        :requested-at="requestedAt"
        :rounds="rounds"
        :feedback="feedback"
        :since-unavailable="r.sinceUnavailable.value"
        @see-changes="seeChanges"
      />
    </div>
    <InboxDeliveryTasks
      v-else-if="openTab === 'tasks'"
      v-model:confirmed-criteria="confirmedCriteria"
      v-model:confirmed-tasks="confirmedTasks"
      :rows="rows"
      :requested-at="requestedAt"
      :can-tick="canAct"
      :obligations="obligations"
      :confirmed="confirmed"
    />
    <InboxDeliveryRounds
      v-else-if="openTab === 'review' && rounds.length"
      :rounds="rounds"
    />
    <InboxPrDescription
      v-else-if="openTab === 'pr' && review?.pr"
      :pr="review.pr"
    />
    <InboxDeliveryDiff
      v-else-if="openTab === 'diff' && review?.pr"
      v-model:view="diffView"
      :pr="review.pr"
      :r="r"
    />
    <MarkdownText
      v-else-if="openTab === 'message' || openTab === 'review'"
      :text="item.body"
      class="text-sm break-words"
    />

    <template #footer>
      <InboxPanelFooter
        v-if="canAct"
        :ctx="ctx"
        :mobile="mobile"
        :composer="ctx.composerChosen"
        approve-label="Approve task"
      >
        <p
          v-if="item.type === 'delivery_review'"
          class="text-xs text-muted-foreground"
          data-testid="inbox-delivery-approving"
        >
          {{ r.approvalNote.value }}
        </p>
      </InboxPanelFooter>
    </template>
  </InboxPanelLayout>
</template>
