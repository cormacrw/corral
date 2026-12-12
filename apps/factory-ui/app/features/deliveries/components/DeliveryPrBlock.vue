<script setup lang="ts">
import { inboxPath } from '#layers/factory/app/utils/routes'
import type { Delivery } from '@corral/contracts'
import { useQuery } from '@tanstack/vue-query'
import { inboxQuery } from '#layers/factory/app/queries/inbox'
import { DELIVERY_REVIEW_MODE, DELIVERY_REVIEW_STATE } from '#layers/factory/app/utils/labels'

// A parent's PR on its flyout and page (design/parent-task.md): the link, its state and
// the review mode. The human's next step is one click, in the Inbox.
const props = defineProps<{ delivery: Delivery }>()
const shown = computed(() => Boolean(props.delivery.prUrl && props.delivery.reviewMode !== 'direct'))
// Only an item that exists: a review, a stopped parent or a rebase's question
const inbox = useQuery(computed(() => ({ ...inboxQuery(), enabled: shown.value })))
const item = computed(() => inbox.data.value?.needsYou.find(i => i.id === props.delivery.id) ?? null)
</script>

<template>
  <div
    v-if="delivery.prUrl && delivery.reviewMode !== 'direct'"
    class="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3 text-sm"
    data-testid="delivery-pr"
  >
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <a
        :href="delivery.prUrl"
        target="_blank"
        rel="noopener"
        class="font-medium text-brand hover:underline"
      >Task's PR #{{ delivery.prNumber }}</a>
      <AppBadge
        v-if="delivery.reviewState"
        :label="DELIVERY_REVIEW_STATE[delivery.reviewState].label"
        :color="DELIVERY_REVIEW_STATE[delivery.reviewState].color"
        variant="subtle"
        size="sm"
      />
    </div>
    <p
      class="text-xs text-muted-foreground"
      :title="DELIVERY_REVIEW_MODE[delivery.reviewMode].description"
    >
      Review mode: {{ DELIVERY_REVIEW_MODE[delivery.reviewMode].label }}
    </p>
    <div v-if="item">
      <AppButton
        :to="inboxPath(delivery.id)"
        :label="item.type === 'delivery_review' ? 'Review in the Inbox' : 'Open in the Inbox'"
        icon="i-hugeicons-inbox"
        size="sm"
        class="max-sm:min-h-11"
      />
    </div>
  </div>
</template>
