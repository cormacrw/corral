<script setup lang="ts">
// The module rail: one labelled icon per registered module, left of the
// module's own sidebar (.corral/wiki/frontend-structure.md). Going back to a
// module opens the page you left it on; its own icon, once you're in it, opens
// its start. With the sidebar collapsed, hovering the rail slides it out.
const { modules, active } = useModules()
const { peek, release } = useSidebarPeek()
const route = useRoute()
const lastPath = useState<Record<string, string>>('module-rail-last', () => ({}))
watch(() => route.fullPath, (path) => {
  if (active.value) lastPath.value = { ...lastPath.value, [active.value.id]: path }
}, { immediate: true })
const items = computed(() => modules.value.map(module => ({
  ...module,
  current: module.id === active.value?.id,
  href: module.id === active.value?.id ? module.to : lastPath.value[module.id] ?? module.to
})))
</script>

<template>
  <nav
    aria-label="Modules"
    class="flex w-[4.5rem] shrink-0 flex-col items-center gap-1.5 border-e border-sidebar-border bg-sidebar py-2"
    @mouseenter="peek"
    @mouseleave="release"
  >
    <NuxtLink
      v-for="item in items"
      :key="item.id"
      :to="item.href"
      :aria-current="item.current ? 'true' : undefined"
      :class="['flex size-14 flex-col items-center justify-center gap-1 rounded-lg px-1 transition-colors', item.current ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground']"
    >
      <Icon
        :name="item.icon"
        class="size-5"
      />
      <span class="w-full truncate text-center text-[11px] leading-none font-medium">{{ item.label }}</span>
    </NuxtLink>
  </nav>
</template>
