<script setup lang="ts">
// The module rail: one icon per registered module, left of the module's own
// sidebar (.corral/wiki/frontend-structure.md). Going back to a module opens
// the page you left it on; its own icon, once you're in it, opens its start.
const { modules, active } = useModules()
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
    class="flex w-12 shrink-0 flex-col items-center gap-1 border-e border-sidebar-border bg-sidebar py-2"
  >
    <UiTooltipProvider :delay-duration="200">
      <UiTooltip
        v-for="item in items"
        :key="item.id"
      >
        <UiTooltipTrigger as-child>
          <NuxtLink
            :to="item.href"
            :aria-label="item.label"
            :aria-current="item.current ? 'true' : undefined"
            :class="['flex size-9 items-center justify-center rounded-md transition-colors', item.current ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground']"
          >
            <Icon
              :name="item.icon"
              class="size-5"
            />
          </NuxtLink>
        </UiTooltipTrigger>
        <UiTooltipContent side="right">
          {{ item.label }}
        </UiTooltipContent>
      </UiTooltip>
    </UiTooltipProvider>
  </nav>
</template>
