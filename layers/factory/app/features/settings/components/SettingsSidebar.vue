<script setup lang="ts">
import { SECTIONS, SETTINGS_SECTIONS, settingsPath } from '#layers/factory/app/utils/routes'

// The Settings sidebar beside the module rail (design/settings.md): its
// sections, as Stable's and Reins' sidebars list theirs. Phones list the
// sections on /settings instead (SettingsMobile).
const route = useRoute()
const install = useInstall()
// /settings shows Profile on desktop, so it counts as that section
const current = computed(() => {
  const path = route.path.replace(/\/$/, '')
  return path === SECTIONS.settings.to ? settingsPath('profile') : path
})
</script>

<template>
  <AppModuleSidebar>
    <UiSidebarContent>
      <UiSidebarGroup>
        <nav aria-label="Settings">
          <UiSidebarMenu class="gap-0.5">
            <UiSidebarMenuItem
              v-for="section in SETTINGS_SECTIONS"
              :key="section.section"
            >
              <UiSidebarMenuButton
                as-child
                :tooltip="section.label"
                :is-active="current === settingsPath(section.section)"
              >
                <NuxtLink
                  :to="settingsPath(section.section)"
                  :aria-current="current === settingsPath(section.section) ? 'page' : undefined"
                >
                  <Icon :name="section.icon" />
                  <span>{{ section.label }}</span>
                </NuxtLink>
              </UiSidebarMenuButton>
            </UiSidebarMenuItem>
          </UiSidebarMenu>
        </nav>
        <p class="mt-3 px-2 text-xs text-muted-foreground">
          These apply everywhere. Each project has its own settings in Factory.
        </p>
      </UiSidebarGroup>
      <!-- Only where the browser can install it, and not once installed -->
      <UiSidebarGroup v-if="install.mode.value">
        <UiSidebarGroupLabel>App</UiSidebarGroupLabel>
        <SettingsInstallRow dense />
      </UiSidebarGroup>
    </UiSidebarContent>
    <UiSidebarFooter>
      <div class="flex items-center justify-end gap-2">
        <AppColorModeButton />
        <UiSidebarTrigger />
      </div>
    </UiSidebarFooter>
    <UiSidebarRail />
  </AppModuleSidebar>
</template>
