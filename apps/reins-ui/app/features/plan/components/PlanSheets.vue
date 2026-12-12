<script setup lang="ts">
import type { Plan } from '@corral/contracts'
import type { PlanApprovalTarget } from '@corral/core'
import { provideFlyoutHost } from '#layers/factory/app/composables/useTaskFlyout'

// Phones show the plan in a bottom sheet, and a task or delivery from it in a
// taller sheet over it (design/plan.md#mobile), wherever a plan is on screen.
// Opening from inside stays on this route rather than going to the task's page.
const props = defineProps<{ plan: Plan | null, previous: Plan | null, approvingTo?: PlanApprovalTarget | null, disabled?: boolean }>()
const emit = defineEmits<{ approve: [to: PlanApprovalTarget] }>()
provideFlyoutHost({ sheets: true })
const flyout = useTaskFlyout()

// The plan sheet stays under a task or delivery opened from it
const planUnder = ref(false)
// The drawers also report closing when the route closed them, so check first
const detailSheet = computed({
  get: () => Boolean(flyout.ref.value || flyout.delivery.value),
  // Dismissing goes back to what the item was opened from: the plan, or another item
  set: (open) => {
    if (open || !detailSheet.value) return
    if (planUnder.value || flyout.canGoBack.value) flyout.back()
    else void flyout.close()
  }
})
watch([flyout.plan, detailSheet], ([, detail], [wasPlan]) => {
  planUnder.value = detail && (planUnder.value || wasPlan)
})
const planSheet = computed({
  get: () => flyout.plan.value || (planUnder.value && detailSheet.value),
  set: (open) => { if (!open && flyout.plan.value) void flyout.close() }
})
</script>

<template>
  <AppDrawer
    v-model:open="planSheet"
    :title="props.plan ? `Plan v${props.plan.version}` : 'Plan'"
    content-class="h-[88svh]"
  >
    <template #content>
      <div
        v-if="props.plan"
        class="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)]"
        data-testid="plan-sheet"
      >
        <PlanDetail
          :plan="props.plan"
          :previous="props.previous"
          :approving-to="props.approvingTo"
          :disabled="props.disabled"
          sheet
          class="flex-1"
          @approve="emit('approve', $event)"
          @close="flyout.close()"
        />
      </div>
    </template>
  </AppDrawer>
  <AppDrawer
    v-model:open="detailSheet"
    :title="flyout.ref.value ? `Task ${flyout.ref.value}` : 'Task'"
    content-class="h-[94svh]"
  >
    <template #content>
      <div class="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)]">
        <AsyncTaskDetail
          v-if="flyout.ref.value"
          :task-ref="flyout.ref.value"
          mode="flyout"
          class="flex-1"
          @close="detailSheet = false"
        />
        <AsyncDeliveryDetail
          v-else-if="flyout.delivery.value"
          :parent-id="flyout.delivery.value"
          mode="flyout"
          class="flex-1"
          @close="detailSheet = false"
        />
      </div>
    </template>
  </AppDrawer>
</template>
