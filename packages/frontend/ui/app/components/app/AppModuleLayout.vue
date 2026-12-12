<script setup lang="ts">
// Shared shell for standalone modules (Library, Stable): a module sidebar on
// the web right of the module rail, and a safe-area header with a module
// switcher menu on phones (D17).
defineProps<{
  title: string
  icon: string
  barTestId: string
}>()

const device = useDevice()
const { modules, active } = useModules()
const switchTo = computed(() => modules.value
  .filter(module => module.id !== active.value?.id)
  .map(module => ({ label: module.label, icon: module.icon, to: module.to })))
</script>

<template>
  <div
    v-if="device.isMobile.value"
    class="flex h-svh flex-col bg-background text-foreground"
  >
    <header
      class="flex shrink-0 items-center gap-2 border-b px-4 pt-[env(safe-area-inset-top)] ps-[max(1rem,env(safe-area-inset-left))] pe-[max(1rem,env(safe-area-inset-right))]"
      :data-testid="barTestId"
    >
      <div class="flex h-12 min-w-0 flex-1 items-center gap-2">
        <Icon
          :name="icon"
          class="size-5 text-muted-foreground"
        />
        <h1 class="truncate font-semibold">
          {{ title }}
        </h1>
      </div>
      <AppDropdownMenu
        :items="switchTo"
        :content="{ align: 'end' }"
      >
        <AppButton
          label="Modules"
          icon="i-hugeicons-dashboard-square-02"
          color="neutral"
          variant="ghost"
          size="sm"
        />
      </AppDropdownMenu>
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
      <slot />
    </div>
  </div>

  <div
    v-else
    class="flex h-full flex-col bg-background text-foreground"
  >
    <UiSidebarProvider class="relative min-h-0 flex-1">
      <slot name="sidebar" />

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <!-- Below the sidebar's breakpoint it is an overlay, opened from here -->
        <header class="flex h-12 shrink-0 items-center gap-2 border-b px-3 md:hidden">
          <UiSidebarTrigger />
          <h1 class="truncate text-sm font-semibold">
            {{ title }}
          </h1>
        </header>
        <main class="min-h-0 flex-1 overflow-y-auto">
          <slot />
        </main>
      </div>
    </UiSidebarProvider>
  </div>
</template>
