<script setup lang="ts">
import { taskPath } from '#layers/factory/app/utils/routes'
import type { Delivery, Task } from '@corral/contracts'
import { STATUS } from '#layers/factory/app/utils/labels'

defineProps<{ group: { id: string, title: string, merged: number, total: number, delivery?: Delivery }, tasks: Task[] }>()
const expanded = ref(false)
</script>

<template>
  <article class="rounded-lg border border-border p-3">
    <div class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <DeliveryProgressRow v-bind="group" />
      </div>
      <AppButton
        :icon="expanded ? 'i-hugeicons-arrow-up-01' : 'i-hugeicons-arrow-down-01'"
        :aria-label="`${expanded ? 'Collapse' : 'Expand'} ${group.title}`"
        :aria-expanded="expanded"
        :aria-controls="`delivery-tasks-${group.id}`"
        color="neutral"
        variant="ghost"
        class="min-h-11 min-w-11"
        @click="expanded = !expanded"
      />
    </div>
    <div
      v-if="expanded"
      :id="`delivery-tasks-${group.id}`"
      class="mt-3 border-t border-border pt-2"
    >
      <ul class="divide-y divide-border">
        <li
          v-for="task in tasks"
          :key="task.id"
        >
          <NuxtLink
            :to="taskPath(task.ref)"
            class="flex flex-wrap items-center gap-2 rounded px-1 py-3 text-sm hover:bg-muted"
          >
            <span class="font-mono text-xs text-muted-foreground">{{ task.ref }}</span>
            <span class="min-w-0 flex-1">{{ task.title }}</span>
            <AppBadge
              :label="STATUS[task.status].label"
              :color="STATUS[task.status].color"
              variant="subtle"
              size="sm"
            />
          </NuxtLink>
        </li>
      </ul>
      <p
        v-if="tasks.length === 0"
        class="text-sm text-muted-foreground"
      >
        No subtasks yet.
      </p>
    </div>
  </article>
</template>
