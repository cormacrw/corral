<script setup lang="ts">
import type { DeliveryDetail } from '@corral/contracts'
import type { ReviewModeChoice } from '@corral/core'
import { DELIVERY_REVIEW_MODE, REVIEW_MODE_OPTIONS } from '#layers/factory/app/utils/labels'

// How a delivery is reviewed: its PR once it has one, its review mode until then
defineProps<{ delivery: DeliveryDetail }>()
defineEmits<{ change: [mode: ReviewModeChoice] }>()
const reviewModes = REVIEW_MODE_OPTIONS
</script>

<template>
  <section class="space-y-2">
    <h3 class="text-sm font-medium">
      Review
    </h3>
    <DeliveryPrBlock
      v-if="delivery.prUrl && delivery.reviewMode !== 'direct'"
      :delivery="delivery"
    />
    <template v-else>
      <AppSelect
        :model-value="delivery.reviewMode"
        :items="reviewModes"
        :disabled="delivery.reviewModeLocked"
        aria-label="Subtask review mode"
        :aria-describedby="delivery.reviewModeLocked ? 'delivery-review-mode-note' : undefined"
        class="w-full"
        @update:model-value="$emit('change', $event as ReviewModeChoice)"
      />
      <p
        v-if="delivery.reviewModeLocked"
        id="delivery-review-mode-note"
        class="text-xs text-muted-foreground"
      >
        Locked because a subtask has submitted work.
      </p>
      <p
        v-else
        class="text-xs text-muted-foreground"
      >
        {{ DELIVERY_REVIEW_MODE[delivery.reviewMode].description }}. You can change this until a task opens a PR.
      </p>
      <p
        v-if="delivery.reviewMode !== 'direct'"
        class="text-xs text-muted-foreground"
      >
        The task's PR opens once every subtask is complete. Human checks are confirmed there.
      </p>
    </template>
  </section>
</template>
