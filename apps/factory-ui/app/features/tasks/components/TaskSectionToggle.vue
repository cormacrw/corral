<script setup lang="ts">
defineProps<{ label: string }>()
const open = defineModel<boolean>({ required: true })
</script>

<template>
  <AppButton
    :label="label"
    :icon="open ? 'i-hugeicons-arrow-down-01' : 'i-hugeicons-arrow-right-01'"
    variant="link"
    color="neutral"
    size="xs"
    class="mb-1 px-0 text-xs font-medium text-muted-foreground"
    :aria-expanded="open"
    @click="open = !open"
  />
</template>
