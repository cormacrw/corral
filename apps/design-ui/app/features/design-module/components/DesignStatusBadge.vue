<script setup lang="ts">
import type { Tone } from '#layers/ui/app/lib/tone'

// A catalog's or a session's state: a subtle badge whose icon spins while work runs
defineProps<{ status: { label: string, color: Tone, icon: string, spin?: boolean } }>()
</script>

<template>
  <AppBadge
    :color="status.color"
    variant="subtle"
    size="md"
    class="shrink-0 gap-1"
  >
    <Icon
      :name="status.icon"
      :class="['size-3', status.spin && 'animate-spin motion-reduce:animate-none']"
    />
    {{ status.label }}
  </AppBadge>
</template>
