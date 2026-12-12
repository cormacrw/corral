<script setup lang="ts">
import { TONE_TEXT } from '#layers/ui/app/lib/tone'
import type { DeliveryDetail } from '@corral/contracts'
import { isTaskDone } from '@corral/core'
import { deliveryReviewStatus, deliveryWithLiveCounts, statusCounts } from '#layers/factory/app/utils/labels'

// How far a delivery has come, and what its review is waiting on
const props = defineProps<{ delivery: DeliveryDetail }>()
// Progress counts tasks on the board or in the Backlog; Drafts aren't yet
const placed = computed(() => props.delivery.tasks.filter(t => t.status !== 'draft'))
const merged = computed(() => placed.value.filter(isTaskDone).length)
const drafts = computed(() => props.delivery.tasks.length - placed.value.length)
const byStatus = computed(() => statusCounts(props.delivery.tasks))
const reviewStatus = computed(() => deliveryReviewStatus(deliveryWithLiveCounts(props.delivery, props.delivery.tasks)))
// The PR block says this itself, unless the branch's state needs saying too
const inPrBlock = computed(() => props.delivery.prUrl && props.delivery.reviewMode !== 'direct' && !props.delivery.sync)
</script>

<template>
  <section>
    <div class="mb-1 flex items-center justify-between text-xs text-muted-foreground">
      <span class="font-medium">Progress</span>
      <span>{{ merged }} of {{ placed.length }} done<span v-if="drafts"> · {{ drafts }} draft{{ drafts === 1 ? '' : 's' }}</span></span>
    </div>
    <div
      role="progressbar"
      :aria-label="`${merged} of ${placed.length} tasks done`"
      :aria-valuenow="merged"
      aria-valuemin="0"
      :aria-valuemax="placed.length"
      class="flex h-1.5 overflow-hidden rounded-full bg-input"
    >
      <span
        class="bg-success"
        :style="{ width: placed.length ? `${(merged / placed.length) * 100}%` : '0' }"
      />
    </div>
    <div class="mt-2 flex flex-wrap gap-1">
      <StatusBadge
        v-for="s in byStatus"
        :key="s.label"
        :status="s.status"
        :label="`${s.label} ${s.count}`"
        size="xs"
      />
    </div>
    <p
      v-if="reviewStatus && !inPrBlock"
      :class="['mt-2 text-sm font-medium', TONE_TEXT[reviewStatus.color]]"
    >
      {{ reviewStatus.label }}
    </p>
  </section>
</template>
