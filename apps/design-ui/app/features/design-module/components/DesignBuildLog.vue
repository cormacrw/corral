<script setup lang="ts">
// A failed build's log, closed until asked for
defineProps<{ log: string }>()
const open = ref(false)
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <button
      type="button"
      class="flex items-center gap-1.5 self-start rounded-md py-0.5 ps-1 pe-2 text-xs text-muted-foreground hover:bg-muted"
      :aria-expanded="open"
      data-testid="design-build-log-toggle"
      @click="open = !open"
    >
      <Icon
        name="i-hugeicons-arrow-right-01"
        :class="['size-3.5 shrink-0 transition-transform', open && 'rotate-90']"
      />
      Build log
    </button>
    <pre
      v-if="open"
      class="max-h-64 overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-xs/5 whitespace-pre-wrap text-foreground"
    >{{ log }}</pre>
  </div>
</template>
