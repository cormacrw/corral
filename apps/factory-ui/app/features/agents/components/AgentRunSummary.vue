<script setup lang="ts">
import type { Project, Run } from '@corral/contracts'
import { projectColor, runRef, runTitle } from '#layers/factory/app/utils/labels'

// A run's lines in the mobile agent page's lists. `live` shows a ticking timer
// inside the leaf ElapsedTime component so the whole page never re-renders.
const props = defineProps<{ run: Run, project: Project | null, live?: boolean }>()
const detail = computed(() => [props.project?.name, `Run #${props.run.number}`].filter(Boolean).join(' · '))
</script>

<template>
  <span class="flex items-center gap-2">
    <span class="font-mono text-xs text-muted-foreground">{{ runRef(run) }}</span>
    <span :class="['ms-auto text-xs text-muted-foreground', live && 'tabular-nums']">
      <ElapsedTime
        v-if="live"
        :from="run.startedAt"
      />
      <TimeAgo
        v-else
        :at="run.queuedAt"
      />
    </span>
  </span>
  <span class="truncate font-medium text-foreground">{{ runTitle(run) }}</span>
  <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
    <span
      v-if="project"
      class="size-2 shrink-0 rounded-full"
      :style="{ backgroundColor: projectColor(project) }"
      aria-hidden="true"
    />
    {{ detail }}<template v-if="!live"> · <ElapsedTime
      :from="run.startedAt"
      :to="run.endedAt"
    /></template>
  </span>
</template>
