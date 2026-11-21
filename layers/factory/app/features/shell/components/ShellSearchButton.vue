<script setup lang="ts">
// Opens the search palette from the shell's header (ShellSearch has ⌘K too)
const emit = defineEmits<{ search: [] }>()
</script>

<template>
  <button
    type="button"
    class="flex h-8 w-full items-center gap-2 rounded-md border border-sidebar-border bg-background/60 px-2.5 text-sm text-muted-foreground shadow-xs transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
    @click="emit('search')"
  >
    <Icon
      name="i-hugeicons-search-01"
      class="size-4"
    />
    <span class="flex-1 text-start">Search…</span>
    <UiKbd>⌘K</UiKbd>
  </button>
</template>
