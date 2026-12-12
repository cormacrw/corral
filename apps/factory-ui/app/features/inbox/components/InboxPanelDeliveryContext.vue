<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { Task } from '@corral/contracts'
import { deliveryQuery } from '#layers/factory/app/queries/deliveries'

const props = defineProps<{ task: Task | null, prNumber: string | null, canAct: boolean }>()
const delivery = useQuery(computed(() => ({ ...deliveryQuery(props.task?.parentId ?? ''), enabled: Boolean(props.task?.parentId) })))
const grouped = computed(() => delivery.data.value?.reviewMode === 'parent' ? delivery.data.value : null)
const hasPr = computed(() => props.prNumber && props.task?.type !== 'spike' && props.task?.type !== 'design')
const { openDelivery } = useTaskFlyout()
</script>

<template>
  <div
    v-if="grouped"
    class="flex flex-col gap-1 text-sm text-muted-foreground"
    data-testid="inbox-delivery-context"
  >
    <p class="flex items-center gap-1.5">
      <Icon
        name="i-hugeicons-git-branch"
        class="size-4 shrink-0"
      />
      <span>Part of
        <button
          type="button"
          class="font-medium text-foreground hover:underline"
          @click="openDelivery(grouped.id)"
        >{{ grouped.title }}</button>.
        You'll review it all together at the task's PR.</span>
    </p>
    <p v-if="canAct && hasPr">
      Approve and merge PR #{{ prNumber }} into the task's branch, or request changes.
    </p>
  </div>
</template>
