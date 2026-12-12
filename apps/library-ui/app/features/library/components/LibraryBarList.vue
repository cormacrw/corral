<script setup lang="ts">
// A ranked list of horizontal bars: each row's label, a bar as long as its
// share of the largest, and the value printed beside it
const props = withDefaults(defineProps<{
  items: { key: string, label: string, sublabel?: string, value: number, to?: string }[]
  format?: (value: number) => string
  empty?: string
}>(), { format: (value: number) => value.toLocaleString(), empty: 'Nothing yet.' })
const max = computed(() => Math.max(1, ...props.items.map(item => item.value)))
const NuxtLink = resolveComponent('NuxtLink')
</script>

<template>
  <p
    v-if="!items.length"
    class="text-sm text-muted-foreground"
  >
    {{ empty }}
  </p>
  <ol
    v-else
    class="flex flex-col gap-2.5"
  >
    <li
      v-for="item in items"
      :key="item.key"
      class="flex flex-col gap-1"
    >
      <div class="flex items-baseline justify-between gap-3 text-sm">
        <component
          :is="item.to ? NuxtLink : 'span'"
          :to="item.to"
          class="min-w-0 truncate"
          :class="item.to && 'hover:underline'"
        >
          {{ item.label }}
          <span
            v-if="item.sublabel"
            class="ml-1 text-xs text-muted-foreground"
          >{{ item.sublabel }}</span>
        </component>
        <span class="shrink-0 font-medium tabular-nums">{{ format(item.value) }}</span>
      </div>
      <div class="h-1.5 w-full rounded-full bg-muted">
        <div
          class="h-full rounded-full bg-(--series-1)"
          :style="{ width: `${Math.max(2, (item.value / max) * 100)}%` }"
        />
      </div>
    </li>
  </ol>
</template>
