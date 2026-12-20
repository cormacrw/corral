<script setup lang="ts">
import type { Task } from '@corral/contracts'
import { PRIORITY, cardTypeIcon, priorityText } from '#layers/factory/app/utils/labels'

// A Board task card on desktop and phone (design/board.md). The card is a div
// with its title as the keyboard control, so it can hold other buttons. A
// click anywhere does what the title does: emits `open`, or follows `to` when
// the title is a link. `pressed` marks a card that toggles, as on desktop.
const props = defineProps<{
  task: Task
  tasks: Task[]
  delivery?: string | null
  to?: string
  pressed?: boolean
}>()
const emit = defineEmits<{ open: [] }>()

const reworkLabels = {
  changes_requested: 'Changes requested',
  human_request_changes: 'Your feedback',
  ci_failed: 'CI failed',
  base_conflict: 'Base conflict'
}

const typeIcon = computed(() => cardTypeIcon(props.task.type))
const priorityClass = computed(() => priorityText(props.task))

function onClick(event: MouseEvent) {
  if (!props.to) emit('open')
  // The title's own link has already navigated
  else if (!(event.target as Element).closest('a')) void navigateTo(props.to)
}
</script>

<template>
  <BorderGlow
    :active="Boolean(task.lease)"
    :glow-radius="8"
    class="shrink-0"
  >
    <div
      :class="[
        'flex shrink-0 cursor-pointer flex-col gap-1.5 rounded-md border border-border bg-background px-3 py-2.5 text-sm has-[[data-card-title]:focus-visible]:ring-2 has-[[data-card-title]:focus-visible]:ring-primary',
        to ? 'active:bg-muted' : 'hover:border-input',
        task.lease && 'border-primary/60',
        pressed && 'border-primary ring-1 ring-primary'
      ]"
      data-testid="task-card"
      @click="onClick"
    >
      <NuxtLink
        v-if="to"
        :to="to"
        data-card-title
        class="font-medium wrap-anywhere text-foreground outline-none"
      >
        {{ task.title }}
      </NuxtLink>
      <button
        v-else
        type="button"
        :aria-pressed="pressed"
        data-card-title
        class="cursor-pointer text-start font-medium wrap-anywhere text-foreground outline-none"
      >
        {{ task.title }}
      </button>
      <span
        v-if="delivery"
        class="truncate text-xs text-muted-foreground"
      >{{ delivery }}</span>
      <span
        v-if="task.status === 'ready' && task.reworkReason"
        class="text-xs font-medium text-warning"
      >{{ reworkLabels[task.reworkReason] }}</span>
      <TaskCardMeta
        :task-ref="task.ref"
        :pr-number="task.pr?.number ?? null"
        :at="task.updatedAt"
      />
      <span class="flex items-center gap-2 text-xs">
        <span :class="priorityClass">{{ PRIORITY[task.priority].label }}</span>
        <span class="ms-auto flex items-center gap-2">
          <TaskCardBlockers
            v-if="task.status === 'ready' && (task.dependsOn.length > 0 || task.waitingOnDeliveries.length > 0)"
            :task="task"
            :tasks="tasks"
          />
          <Icon
            v-if="typeIcon"
            :name="typeIcon.name"
            role="img"
            :aria-label="typeIcon.label"
            class="size-4 text-muted-foreground"
          />
          <TaskCardAssignee :task="task" />
        </span>
      </span>
    </div>
  </BorderGlow>
</template>
