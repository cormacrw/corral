<script setup lang="ts">
import type { Plan } from '@corral/contracts'
import { approvedPlanSummary, type PlanApprovalTarget } from '@corral/core'
import { PLAN_STATUS } from '#layers/factory/app/utils/labels'
import { currentTasks } from '#layers/reins/app/features/plan/utils/plan-versions'
import PlanDetailBody from '#layers/reins/app/features/plan/components/PlanDetailBody.vue'

// The session's latest plan, beside the thread or in the flyout (design/plan.md). Each
// revision replaces it here rather than adding another card to the chat.
// `sheet`: in the mobile bottom sheet, where the approve buttons share the width.
// `disabled`: nothing can be approved for now, as while Juno is working.
// `card`: floating beside the desktop thread, which has no close or back.
const props = defineProps<{ plan: Plan, previous: Plan | null, approvingTo?: PlanApprovalTarget | null, disabled?: boolean, sheet?: boolean, card?: boolean }>()
const emit = defineEmits<{ approve: [to: PlanApprovalTarget], close: [] }>()
const flyout = useTaskFlyout()

const tasks = computed(() => currentTasks(props.plan))
// A revised Ready task stays in Ready with either button
const revisesReady = computed(() => tasks.value.some(t => t.revises && t.status === 'ready'))
</script>

<template>
  <section
    :aria-label="`Plan v${props.plan.version}: ${props.plan.title}`"
    class="flex h-full min-h-0 flex-col"
  >
    <header class="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
      <AppButton
        v-if="!props.card && flyout.canGoBack.value"
        icon="i-hugeicons-arrow-left-02"
        variant="ghost"
        color="neutral"
        size="sm"
        aria-label="Back"
        class="-ms-2"
        @click="flyout.back()"
      />
      <AppBadge
        :label="`Plan v${props.plan.version}`"
        color="neutral"
        variant="subtle"
        size="sm"
      />
      <AppBadge
        :label="PLAN_STATUS[props.plan.status].label"
        :color="PLAN_STATUS[props.plan.status].color"
        variant="subtle"
        size="sm"
      />
      <AppButton
        v-if="!props.card"
        icon="i-hugeicons-cancel-01"
        variant="ghost"
        color="neutral"
        size="sm"
        aria-label="Close"
        class="ms-auto"
        @click="emit('close')"
      />
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <PlanDetailBody
        :plan="props.plan"
        :previous="props.previous"
      />
    </div>

    <footer class="flex shrink-0 flex-col gap-2 border-t border-border p-4 text-sm">
      <template v-if="props.plan.status === 'proposed'">
        <div class="flex flex-wrap gap-2">
          <AppButton
            label="Add to board"
            icon="i-hugeicons-kanban"
            :class="props.sheet && 'flex-1 justify-center'"
            :loading="props.approvingTo === 'ready'"
            :disabled="props.disabled || props.approvingTo != null"
            @click="emit('approve', 'ready')"
          />
          <AppButton
            label="Add to backlog"
            icon="i-hugeicons-left-to-right-list-bullet"
            variant="outline"
            color="neutral"
            :class="props.sheet && 'flex-1 justify-center'"
            :loading="props.approvingTo === 'backlog'"
            :disabled="props.disabled || props.approvingTo != null"
            @click="emit('approve', 'backlog')"
          />
        </div>
        <span class="text-xs text-muted-foreground">New tasks stay Drafts, and revised ones unchanged, until you choose. The board schedules them now; the Backlog keeps them for later or for refining.<template v-if="revisesReady"> A revised Ready task stays in Ready either way.</template></span>
      </template>
      <span
        v-else-if="props.plan.status === 'approved'"
        class="text-success"
      >✓ {{ approvedPlanSummary(props.plan.tasks) }}.</span>
      <span
        v-else
        class="text-muted-foreground"
      >Replaced by a later version.</span>
    </footer>
  </section>
</template>
