<script setup lang="ts">
import { computed } from 'vue'
import type { PatchTaskInput, Task } from '@corral/contracts'
import { taskNumber } from '#layers/factory/app/utils/labels'

const props = defineProps<{ task: Task, projectTasks: Task[], readonly: boolean }>()
const emit = defineEmits<{ patch: [input: PatchTaskInput] }>()

const tasksByRef = computed(() => new Map(props.projectTasks.map(t => [t.ref, t])))
const dependencies = computed(() => props.task.dependsOn.map(ref => ({ ref, task: tasksByRef.value.get(ref) })))
const choices = computed(() => {
  const existing = new Set(props.task.dependsOn)
  return props.projectTasks
    .filter(t => t.id !== props.task.id && !existing.has(t.ref))
    .map(t => ({ label: `${t.ref} ${t.title}`, value: t.number }))
})

function add(n: number | null) {
  if (n !== null) emit('patch', { dependsOn: [...props.task.dependsOn.map(taskNumber), n] })
}
function remove(ref: string) {
  emit('patch', { dependsOn: props.task.dependsOn.filter(r => r !== ref).map(taskNumber) })
}
</script>

<template>
  <section>
    <h3 class="mb-1 text-xs font-medium text-muted-foreground">
      Depends on
    </h3>
    <ul
      v-if="dependencies.length > 0"
      class="flex flex-col gap-1"
    >
      <li
        v-for="dep in dependencies"
        :key="dep.ref"
        class="flex items-center gap-2 text-sm"
      >
        <TaskLink
          :task-ref="dep.ref"
          class="font-mono"
        />
        <span class="truncate">{{ dep.task?.title ?? '' }}</span>
        <StatusBadge
          v-if="dep.task"
          :status="dep.task.status"
          size="xs"
        />
        <AppButton
          v-if="!readonly"
          icon="i-hugeicons-cancel-01"
          size="xs"
          variant="ghost"
          color="neutral"
          class="tap-target ms-auto shrink-0"
          :aria-label="`Remove dependency ${dep.ref}`"
          @click="remove(dep.ref)"
        />
      </li>
    </ul>
    <p
      v-else
      class="text-sm text-muted-foreground"
    >
      Nothing
    </p>
    <!-- An action, not a value: bound to null, the same task can be added again after removing it -->
    <AppSelectMenu
      v-if="!readonly"
      :model-value="null"
      :items="choices"
      value-key="value"
      placeholder="Add dependency"
      icon="i-hugeicons-add-01"
      variant="ghost"
      size="sm"
      class="mt-1 -ms-2.5"
      :search-input="{ placeholder: 'Search tasks' }"
      @update:model-value="add($event as number | null)"
    />
  </section>
</template>
