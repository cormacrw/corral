<script setup lang="ts">
// One row of the docs tree: an optional chevron that opens and closes it, an
// icon and a label that links where it leads. Indented by its depth.
const props = defineProps<{
  depth: number
  label: string
  icon: string
  to?: string
  active?: boolean
  expanded?: boolean
  // Has children to open
  expandable?: boolean
  count?: number
  strong?: boolean
  // The whole name, on hover, when the label is short for it
  title?: string
}>()
const emit = defineEmits<{ toggle: [] }>()
const NuxtLink = resolveComponent('NuxtLink')
</script>

<template>
  <div
    class="group/row flex h-7 items-center gap-1 rounded-md pr-2 text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
    :class="active && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'"
    :style="{ paddingLeft: `${4 + props.depth * 12}px` }"
  >
    <button
      v-if="expandable"
      type="button"
      class="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
      :aria-label="expanded ? `Close ${label}` : `Open ${label}`"
      :aria-expanded="expanded"
      @click="emit('toggle')"
    >
      <Icon
        name="i-hugeicons-arrow-right-01"
        class="size-3.5 transition-transform"
        :class="expanded && 'rotate-90'"
      />
    </button>
    <span
      v-else
      class="size-5 shrink-0"
    />
    <component
      :is="to ? NuxtLink : 'button'"
      :to="to"
      :type="to ? undefined : 'button'"
      class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      :class="strong && 'font-medium text-sidebar-foreground'"
      :aria-current="active ? 'page' : undefined"
      :title="title"
      @click="!to && emit('toggle')"
    >
      <Icon
        :name="icon"
        class="size-4 shrink-0 text-muted-foreground"
      />
      <span class="truncate">{{ label }}</span>
    </component>
    <span
      v-if="count !== undefined"
      class="shrink-0 text-xs text-muted-foreground tabular-nums"
    >{{ count }}</span>
  </div>
</template>
