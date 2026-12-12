<script setup lang="ts">
import { TONE_TEXT } from '#layers/ui/app/lib/tone'
import type { Delivery } from '@corral/contracts'
import { DELIVERY_REVIEW_MODE, deliveryReviewStatus } from '#layers/factory/app/utils/labels'

// A delivery's review mode, what its review is waiting on and its PR (D27)
const props = defineProps<{ delivery: Delivery }>()
const status = computed(() => deliveryReviewStatus(props.delivery))
</script>

<template>
  <div class="mt-1.5 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
      <span
        class="text-muted-foreground"
        :title="DELIVERY_REVIEW_MODE[delivery.reviewMode].description"
      >Review: {{ DELIVERY_REVIEW_MODE[delivery.reviewMode].label }}</span>
      <a
        v-if="delivery.prUrl"
        :href="delivery.prUrl"
        target="_blank"
        rel="noopener"
        class="text-brand hover:underline"
      >Task's PR #{{ delivery.prNumber }}</a>
    </div>
    <p
      v-if="status"
      :class="['mt-0.5 font-medium', TONE_TEXT[status.color]]"
    >
      {{ status.label }}
    </p>
  </div>
</template>
