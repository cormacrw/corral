<script setup lang="ts">
import { projectPath } from '#layers/factory/app/utils/routes'
import type { ProjectOverview } from '#layers/factory/app/features/projects/composables/useProjectOverview'
import { matchesOverviewEpicFilter } from '#layers/factory/app/features/board/utils/board'

const props = defineProps<{ overview: ProjectOverview }>()
const { project, tasks, epics, loading } = props.overview
const route = useRoute()
const router = useRouter()
const tabs = [
  { label: 'Needs you', value: 'needs-you', slot: 'needs-you' as const },
  { label: 'With subtasks', value: 'epics', slot: 'epics' as const },
  { label: 'Flow', value: 'flow', slot: 'flow' as const },
  { label: 'Activity', value: 'activity', slot: 'activity' as const }
]
const filters = [
  { label: 'Open', value: 'open' },
  { label: 'In Progress', value: 'in-progress' },
  { label: 'Closed', value: 'closed' }
] as const
const tab = computed({
  get: () => tabs.find(item => item.value === route.query.tab)?.value ?? 'needs-you',
  set: (value) => { void router.push({ query: { ...route.query, tab: value } }) }
})
const filter = computed({
  get: () => filters.find(item => item.value === route.query.epicFilter)?.value ?? 'open',
  set: (value) => { void router.push({ query: { ...route.query, epicFilter: value } }) }
})
const tasksByEpic = computed(() => {
  const map = new Map<string, typeof tasks.value>()
  for (const task of tasks.value) {
    if (!task.epicId) continue
    const list = map.get(task.epicId)
    if (list) list.push(task)
    else map.set(task.epicId, [task])
  }
  return map
})
const matching = computed(() => epics.value.flatMap((group) => {
  if (!group.epic) return []
  const groupTasks = tasksByEpic.value.get(group.id) ?? []
  return matchesOverviewEpicFilter(group.epic, groupTasks, filter.value) ? [{ group, tasks: groupTasks }] : []
}))
</script>

<template>
  <AppTabs
    v-model="tab"
    :items="tabs"
    class="mx-4 min-w-0 md:mx-0"
  >
    <template #needs-you>
      <slot name="needs-you" />
    </template>
    <template #epics>
      <section>
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <div
            class="flex gap-1"
            aria-label="Filter tasks with subtasks"
          >
            <AppButton
              v-for="item in filters"
              :key="item.value"
              :label="item.label"
              :variant="filter === item.value ? 'solid' : 'ghost'"
              :aria-pressed="filter === item.value"
              size="sm"
              @click="filter = item.value"
            />
          </div>
          <AppButton
            :to="projectPath(project?.slug ?? '', 'backlog')"
            label="Open Backlog"
            variant="link"
            size="sm"
            class="ms-auto"
          />
        </div>
        <ul class="flex flex-col gap-3">
          <li
            v-for="item in matching"
            :key="item.group.id"
          >
            <OverviewEpicCard
              :group="item.group"
              :tasks="item.tasks"
            />
          </li>
          <li v-if="loading">
            <UiSkeleton class="h-16 w-full" />
          </li>
          <li
            v-else-if="matching.length === 0"
            class="py-4 text-sm text-muted-foreground"
          >
            No tasks with subtasks match this filter.
          </li>
        </ul>
      </section>
    </template>
    <template #flow>
      <ProjectFlow
        v-if="project"
        :slug="project.slug"
      />
    </template>
    <template #activity>
      <slot name="activity" />
    </template>
  </AppTabs>
</template>
