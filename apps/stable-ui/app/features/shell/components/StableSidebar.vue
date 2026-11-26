<script setup lang="ts">
import { STABLE_SECTIONS } from '#layers/stable/app/utils/stable-routes'

// Stable's sidebar, beside the module rail. Stable's own layout uses it, and
// so does Factory's for the agent pages it shows under Stable.
const route = useRoute()
const isActive = (section: typeof STABLE_SECTIONS[number]) => route.path === section.to || (!section.exact && route.path.startsWith(`${section.to}/`))
</script>

<template>
  <AppModuleSidebar>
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
                :is-active="isActive(section)"
              >
                <NuxtLink
                  :to="section.to"
                  :aria-current="isActive(section) ? 'page' : undefined"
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
      <div class="flex items-center justify-end gap-2">
        <AppColorModeButton />
        <UiSidebarTrigger />
      </div>
    </UiSidebarFooter>
    <UiSidebarRail />
  </AppModuleSidebar>
</template>
