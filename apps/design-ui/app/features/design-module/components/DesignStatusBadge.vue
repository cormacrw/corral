<script setup lang="ts">
import type { ProjectStatus } from '#layers/design/app/features/design-module/utils/design'

// A catalog's state: a subtle badge whose icon spins while a build runs
defineProps<{ status: ProjectStatus }>()
</script>

<template>
  <AppBadge
    :color="status.color"
    variant="subtle"
    size="md"
    class="shrink-0 gap-1"
    :data-status="status.key"
    data-testid="design-status"
  >
    <Icon
      :name="status.icon"
      :class="['size-3', status.spin && 'animate-spin motion-reduce:animate-none']"
    />
    {{ status.label }}
  </AppBadge>
</template>
