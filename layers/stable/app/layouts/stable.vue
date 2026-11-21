<script setup lang="ts">
import { STABLE_SECTIONS } from '#layers/stable/app/utils/stable-routes'

// Stable's shell: its own sidebar on the web, right of the module rail. A
// phone has no rail, so its header bar switches modules instead (D17).
const device = useDevice()
const route = useRoute()
const { modules, active } = useModules()
const isActive = (to: string) => route.path === to || route.path.startsWith(`${to}/`)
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
      data-testid="stable-bar"
    >
      <div class="flex h-12 min-w-0 flex-1 items-center gap-2">
        <Icon
          name="i-hugeicons-barns"
          class="size-5 text-muted-foreground"
        />
        <h1 class="truncate font-semibold">
          Stable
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
      <UiSidebar
        collapsible="icon"
        class="absolute! h-full!"
      >
        <UiSidebarHeader>
          <NuxtLink
            to="/stable"
            class="flex items-center gap-2 p-1 font-semibold"
          >
            <Icon
              name="i-hugeicons-barns"
              class="size-6"
            />
            <span class="group-data-[collapsible=icon]:hidden">Stable</span>
          </NuxtLink>
        </UiSidebarHeader>
        <UiSidebarContent>
          <UiSidebarGroup>
            <nav aria-label="Stable">
              <UiSidebarMenu class="gap-0.5">
                <UiSidebarMenuItem
                  v-for="section in STABLE_SECTIONS"
                  :key="section.to"
                >
                  <UiSidebarMenuButton
                    as-child
                    :tooltip="section.label"
                    :is-active="isActive(section.to)"
                  >
                    <NuxtLink
                      :to="section.to"
                      :aria-current="isActive(section.to) ? 'page' : undefined"
                    >
                      <Icon :name="section.icon" />
                      <span>{{ section.label }}</span>
                    </NuxtLink>
                  </UiSidebarMenuButton>
                </UiSidebarMenuItem>
              </UiSidebarMenu>
            </nav>
          </UiSidebarGroup>
        </UiSidebarContent>
        <UiSidebarFooter>
          <div class="flex items-center justify-end gap-2 group-data-[collapsible=icon]:flex-col">
            <AppColorModeButton />
            <UiSidebarTrigger />
          </div>
        </UiSidebarFooter>
        <UiSidebarRail />
      </UiSidebar>

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <!-- Below the sidebar's breakpoint it is an overlay, opened from here -->
        <header class="flex h-12 shrink-0 items-center gap-2 border-b px-3 md:hidden">
          <UiSidebarTrigger />
          <h1 class="truncate text-sm font-semibold">
            Stable
          </h1>
        </header>
        <main class="min-h-0 flex-1 overflow-y-auto">
          <slot />
        </main>
      </div>
    </UiSidebarProvider>
  </div>
</template>
