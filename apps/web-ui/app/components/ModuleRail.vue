<script setup lang="ts">
// The module rail: one labelled icon per registered module, left of the
// module's own sidebar (.corral/wiki/frontend-structure.md), with Settings at
// its foot. Going back to a module opens the page you left it on; its own
// icon, once you're in it, opens its start. With the sidebar collapsed,
// hovering the rail slides it out.
const SETTINGS = { id: 'settings', to: '/settings', label: 'Settings', icon: 'i-hugeicons-settings-01' }
const ITEM_BASE = 'flex size-14 shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-1 transition-colors'
const ITEM_ACTIVE = `${ITEM_BASE} bg-sidebar-accent text-sidebar-accent-foreground`
const ITEM_IDLE = `${ITEM_BASE} text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground`

const { modules, active } = useModules()
const { peek, release } = useSidebarPeek()
const badges = useModuleBadges()
const route = useRoute()
const inSettings = computed(() => route.path === SETTINGS.to || route.path.startsWith(`${SETTINGS.to}/`))
const lastPath = useState<Record<string, string>>('module-rail-last', () => ({}))
watch(() => route.fullPath, (path) => {
  // Settings aren't a module's page to come back to
  const id = active.value?.id
  if (id && !inSettings.value && lastPath.value[id] !== path) {
    lastPath.value = { ...lastPath.value, [id]: path }
  }
}, { immediate: true })
const items = computed(() => [
  ...modules.value.map(module => ({
    ...module,
    current: module.id === active.value?.id && !inSettings.value,
    href: module.id === active.value?.id && !inSettings.value ? module.to : lastPath.value[module.id] ?? module.to
  })),
  { ...SETTINGS, href: SETTINGS.to, current: inSettings.value }
])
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
      :class="[item.current ? ITEM_ACTIVE : ITEM_IDLE, item.id === 'settings' && 'mt-auto']"
    >
      <span class="relative">
        <Icon
          :name="item.icon"
          class="size-5"
        />
        <span
          v-if="badges[item.id]"
          class="absolute -end-2.5 -top-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums"
          :aria-label="`${badges[item.id]} need you`"
        >{{ badges[item.id]! > 99 ? '99+' : badges[item.id] }}</span>
      </span>
      <span class="w-full truncate text-center text-[11px] leading-none font-medium">{{ item.label }}</span>
    </NuxtLink>
  </nav>
</template>
