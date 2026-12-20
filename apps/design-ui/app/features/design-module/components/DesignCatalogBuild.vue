<script setup lang="ts">
import type { DesignProject } from '#layers/design/app/queries/types'
import { timeAgo } from '#layers/design/app/features/design-module/utils/design'

// A project's catalog build above its components: the build in progress, or
// the one that failed while the previous catalog stays current (D41)
const props = defineProps<{ project: DesignProject, rebuilding: boolean }>()
const emit = defineEmits<{ rebuild: [] }>()
const build = computed(() => props.project.build)
</script>

<template>
  <div
    v-if="build && build.status !== 'failed'"
    class="flex items-center gap-3 rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm"
    role="status"
    data-testid="design-catalog-building"
  >
    <Icon
      name="i-hugeicons-loading-03"
      class="size-4 shrink-0 animate-spin text-brand motion-reduce:animate-none"
    />
    <div class="min-w-0 flex-1">
      <p class="font-medium">
        {{ build.status === 'queued' ? 'Catalog build queued' : 'Building the catalog' }}
      </p>
      <p class="truncate text-muted-foreground">
        <span class="font-mono text-xs">{{ build.commit }}</span> · {{ build.commitTitle }}<template v-if="build.runner">
          · on {{ build.runner }}
        </template>
      </p>
      <p
        v-if="project.catalog"
        class="text-xs text-muted-foreground"
      >
        Showing the catalog from <span class="font-mono">{{ project.catalog.commit }}</span> until it finishes.
      </p>
    </div>
  </div>
  <div
    v-else-if="build"
    class="flex flex-col gap-2"
    data-testid="design-catalog-failed"
  >
    <AppAlert
      color="error"
      variant="subtle"
      icon="i-hugeicons-alert-circle"
      :title="`The catalog build of ${build.commit} failed`"
      :description="`${build.error ?? ''} ${project.catalog ? `The catalog below is still the one built from ${project.catalog.commit}, ${timeAgo(project.catalog.finishedAt)}.` : 'There is no earlier catalog to show.'}`"
      :actions="[{ label: 'Rebuild', icon: 'i-hugeicons-refresh', loading: rebuilding, onClick: () => emit('rebuild') }]"
    />
    <DesignBuildLog
      v-if="build.log"
      :log="build.log"
    />
  </div>
</template>
