<script setup lang="ts">
defineProps<{ heading: string, tone?: 'plain' | 'loud' }>()
</script>

<template>
  <div :data-tone="tone">
    {{ heading }}
    <slot />
  </div>
</template>
