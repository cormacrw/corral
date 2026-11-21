<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import type { Epic } from '@corral/contracts'
import type { ReviewModeChoice } from '@corral/core'
import { patchEpic } from '#layers/factory/app/queries/epics'
import { epicReviewStatus, REVIEW_MODE_OPTIONS } from '#layers/factory/app/utils/labels'

// The delivery state of a task in a collapsed one-task epic (D31): it has no
// parent page, so its PR, sync state and review mode show on the task.
const props = defineProps<{ epic: Epic }>()
const toast = useToast()
const patch = useMutation({ ...patchEpic, onError: (e: Error) => toast.add({ title: 'Could not change the review mode', description: e.message, color: 'error' }) })
const modes = REVIEW_MODE_OPTIONS
const status = computed(() => epicReviewStatus(props.epic))
</script>

<template>
  <section
    class="flex flex-col gap-2 text-sm"
    data-testid="task-delivery"
  >
    <h3 class="font-medium">
      Delivery
    </h3>
    <EpicPrBlock :epic="epic" />
    <p
      v-if="status"
      class="text-xs text-muted-foreground"
    >
      {{ status.label }}
    </p>
    <EpicFixAlert
      v-if="epic.sync?.state === 'fixing'"
      :sync="epic.sync"
    />
    <AppSelect
      v-if="!(epic.prUrl && epic.reviewMode !== 'direct')"
      :model-value="epic.reviewMode"
      :items="modes"
      :disabled="epic.reviewModeLocked"
      aria-label="Review mode"
      class="w-full"
      @update:model-value="patch.mutate({ id: epic.id, input: { reviewMode: $event as ReviewModeChoice } })"
    />
  </section>
</template>
