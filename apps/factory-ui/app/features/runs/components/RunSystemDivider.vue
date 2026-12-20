<script setup lang="ts">
defineProps<{ text: string }>()
</script>

<template>
  <div class="flex items-center gap-2 text-xs text-muted-foreground">
    <span class="h-px flex-1 bg-border" />
    <TaskRefText
      :text="text"
      class="max-w-[80%] truncate"
    />
    <span class="h-px flex-1 bg-border" />
  </div>
</template>
