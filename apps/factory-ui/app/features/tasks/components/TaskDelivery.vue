<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import type { Delivery } from '@corral/contracts'
import type { ReviewModeChoice } from '@corral/core'
import { patchDelivery } from '#layers/factory/app/queries/deliveries'
import { deliveryReviewStatus, REVIEW_MODE_OPTIONS } from '#layers/factory/app/utils/labels'

// The delivery state of a task in a collapsed one-task delivery (D31): it has no
// parent page, so its PR, sync state and review mode show on the task.
const props = defineProps<{ delivery: Delivery }>()
const toast = useToast()
const patch = useMutation({ ...patchDelivery, onError: (e: Error) => toast.add({ title: 'Could not change the review mode', description: e.message, color: 'error' }) })
const modes = REVIEW_MODE_OPTIONS
const status = computed(() => deliveryReviewStatus(props.delivery))
</script>

<template>
  <section
    class="flex flex-col gap-2 text-sm"
    data-testid="task-delivery"
  >
    <h3 class="font-medium">
      Delivery
    </h3>
    <DeliveryPrBlock :delivery="delivery" />
    <p
      v-if="status"
      class="text-xs text-muted-foreground"
    >
      {{ status.label }}
    </p>
    <DeliveryFixAlert
      v-if="delivery.sync?.state === 'fixing'"
      :sync="delivery.sync"
    />
    <AppSelect
      v-if="!(delivery.prUrl && delivery.reviewMode !== 'direct')"
      :model-value="delivery.reviewMode"
      :items="modes"
      :disabled="delivery.reviewModeLocked"
      aria-label="Review mode"
      class="w-full"
      @update:model-value="patch.mutate({ id: delivery.id, input: { reviewMode: $event as ReviewModeChoice } })"
    />
  </section>
</template>
