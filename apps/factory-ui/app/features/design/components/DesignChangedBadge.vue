<script setup lang="ts">
import type { Task } from '@corral/contracts'

// Flags a build task whose design has a newer approved version than the
// one it's pinned to, while it hasn't started (D20), or whose Design session
// has sent a newer version since (D41)
const props = defineProps<{ design: Task['design'] }>()
const stale = computed(() => props.design?.newerVersion ? props.design : null)
const source = computed(() => !stale.value ? '' : stale.value.taskRef ?? `the Design session ${stale.value.sessionTitle}`)
const since = computed(() => stale.value?.taskRef === null ? 'been sent' : 'been approved')
</script>

<template>
  <AppTooltip
    v-if="stale"
    :text="`Pinned to v${stale.version} of ${source}; v${stale.newerVersion} has ${since} since`"
  >
    <AppBadge
      :label="`Design changed: v${stale.version} → v${stale.newerVersion}`"
      icon="i-hugeicons-paint-board"
      color="warning"
      variant="subtle"
      size="sm"
      class="shrink-0"
    />
  </AppTooltip>
</template>
