<script setup lang="ts">
import type { Plan, Task } from '@corral/contracts'
import { useQueries } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useLocalStorage } from '#layers/ui/app/composables/useLocalStorage'
import { deliveryQuery } from '#layers/factory/app/queries/deliveries'
import { plural } from '#layers/factory/app/utils/labels'
import { currentTasks } from '#layers/reins/app/features/plan/utils/plan-versions'
import PlanDetailChanges from '#layers/reins/app/features/plan/components/PlanDetailChanges.vue'
import PlanDetailGroup from '#layers/reins/app/features/plan/components/PlanDetailGroup.vue'

// A plan's content: its title and counts, its tasks under each delivery, and what
// changed since the previous version. The plan flyout and a Plan thread in the
// Inbox both show it. The default slot goes under the counts, as a summary;
// `title` replaces the heading, for a pane whose own heading says it.
const props = defineProps<{ plan: Plan, previous: Plan | null }>()

const tasks = computed(() => currentTasks(props.plan))
// The plan's tasks under each of its deliveries, in the order the PM gave them.
// Tasks without a delivery, or a Draft moved to another delivery by hand, are
// listed last, under Other tasks (just Tasks when the plan has no deliveries).
const groups = computed(() => {
  const byParent = new Map<string, Plan['tasks']>()
  const planned = new Set(props.plan.deliveries.map(e => e.id))
  for (const task of tasks.value) {
    const key = task.parentId && planned.has(task.parentId) ? task.parentId : ''
    let list = byParent.get(key)
    if (!list) {
      list = []
      byParent.set(key, list)
    }
    list.push(task)
  }
  const other = { key: '', id: '', title: props.plan.deliveries.length > 0 ? 'Other tasks' : 'Tasks', dependsOn: [], reviewMode: null }
  return [...props.plan.deliveries, other]
    .map(delivery => ({ ...delivery, tasks: byParent.get(delivery.id) ?? [] }))
    .filter(g => g.tasks.length > 0)
})
const deliveryCount = computed(() => groups.value.filter(g => g.id).length)

// Each delivery shows its tasks as a list or a dependency graph, remembered per delivery
const views = useLocalStorage<Record<string, 'list' | 'graph'>>('corral.plan.views', {})
const shownGraphs = computed(() => groups.value.filter(g => g.id && views.value[g.id] === 'graph').map(g => g.id))
const graphs = useQueries({ queries: computed(() => shownGraphs.value.map(id => deliveryQuery(id))), shallow: true })
const graphTasks = computed<Record<string, Task[]>>(() => Object.fromEntries(graphs.value.flatMap(graph => graph.data ? [[graph.data.id, graph.data.tasks]] : [])))
</script>

<template>
  <div>
    <div class="flex flex-col gap-1 px-4 pt-4 pb-3">
      <slot name="title">
        <h2 class="text-lg font-semibold">
          {{ props.plan.title }}
        </h2>
      </slot>
      <p class="text-xs text-muted-foreground">
        <template v-if="deliveryCount > 0">
          {{ plural(deliveryCount, 'delivery') }} ·
        </template>{{ plural(tasks.length, 'task') }}
      </p>
      <slot />
    </div>
    <PlanDetailGroup
      v-for="group in groups"
      :key="group.id"
      :group="group"
      :view="views[group.id] ?? 'list'"
      :graph-tasks="graphTasks[group.id]"
      @update:view="views[group.id] = $event"
    />
    <PlanDetailChanges
      v-if="props.previous"
      :plan="props.plan"
      :previous="props.previous"
    />
  </div>
</template>
