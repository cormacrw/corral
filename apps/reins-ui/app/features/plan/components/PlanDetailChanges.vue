<script lang="ts">
import { computed, ref, watch } from 'vue'
import type { Plan } from '@corral/contracts'
import { plural } from '#layers/factory/app/utils/labels'
import { currentTasks } from '#layers/reins/app/features/plan/utils/plan-versions'

const CHANGE_COLOR = { added: 'success', changed: 'warning', unchanged: 'neutral', removed: 'error' } as const
</script>

<script setup lang="ts">
// What changed since the previous version, collapsed until asked for
const props = defineProps<{ plan: Plan, previous: Plan }>()
const open = ref(false)
watch(() => props.plan.id, () => {
  open.value = false
})

const current = computed(() => currentTasks(props.plan))
// Removed Drafts are deleted (D10), so only their count is left to show
const removed = computed(() => props.plan.tasks.length - current.value.length)
// Which of a changed task's texts differ from the previous version's. Only
// revisions keep their text per version; a Draft shows its current text in
// every version, so a changed Draft gets its badge without this label.
const changed = computed(() => {
  const prevByKey = new Map(props.previous.tasks.map(t => [t.key, t]))
  return current.value
    .filter(t => t.change !== 'unchanged')
    .map((task) => {
      const before = task.change === 'changed' ? prevByKey.get(task.key) : undefined
      const textDiffs: string[] = []
      if (before) {
        if (before.description !== task.description) textDiffs.push('description')
        if (before.implementationPlan !== task.implementationPlan) textDiffs.push('implementation plan')
      }
      return { task, textDiffs }
    })
})
</script>

<template>
  <div
    class="border-t border-border px-4 py-3"
  >
    <AppButton
      :label="`Changes from v${props.previous.version}`"
      :icon="open ? 'i-hugeicons-arrow-down-01' : 'i-hugeicons-arrow-right-01'"
      variant="link"
      color="neutral"
      size="sm"
      class="px-0"
      :aria-expanded="open"
      @click="open = !open"
    />
    <p
      v-if="open && changed.length === 0 && removed === 0"
      class="text-xs text-muted-foreground"
    >
      Nothing changed.
    </p>
    <ul
      v-else-if="open"
      class="flex flex-col gap-1 text-xs"
    >
      <li
        v-if="removed"
        class="text-muted-foreground"
      >
        {{ plural(removed, 'task') }} from v{{ props.previous.version }} removed.
      </li>
      <li
        v-for="{ task, textDiffs } in changed"
        :key="task.key"
        class="flex items-center gap-2"
      >
        <AppBadge
          :label="task.revises && task.change === 'added' ? 'Revised' : task.change[0]!.toUpperCase() + task.change.slice(1)"
          :color="CHANGE_COLOR[task.change]"
          variant="subtle"
          size="xs"
          class="w-20 justify-center"
        />
        <span class="truncate">{{ task.title }}</span>
        <span
          v-if="textDiffs.length"
          class="shrink-0 text-muted-foreground"
        >{{ textDiffs.join(' and ') }} changed</span>
      </li>
    </ul>
  </div>
</template>
