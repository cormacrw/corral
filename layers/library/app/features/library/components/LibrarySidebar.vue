<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { folderLabel, pageFolders } from '#layers/library/app/features/library/utils/library'
import { libraryPagesQuery } from '#layers/library/app/queries/library'
import { LIBRARY_SECTIONS, libraryPagePath } from '#layers/library/app/utils/library-routes'

// Library's sidebar beside the module rail: its places, then every page by folder
const route = useRoute()
const pages = useQuery(libraryPagesQuery())
const folders = computed(() => pageFolders(pages.data.value ?? []))
const isActive = (section: typeof LIBRARY_SECTIONS[number]) => route.path === section.to || (!section.exact && route.path.startsWith(`${section.to}/`))
</script>

<template>
  <AppModuleSidebar>
    <UiSidebarContent>
      <UiSidebarGroup>
        <nav aria-label="Library">
          <UiSidebarMenu class="gap-0.5">
            <UiSidebarMenuItem
              v-for="section in LIBRARY_SECTIONS"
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
      <UiSidebarGroup
        v-for="group in folders"
        :key="group.folder"
        data-testid="library-folder"
      >
        <UiSidebarGroupLabel>{{ folderLabel(group.folder) }}</UiSidebarGroupLabel>
        <UiSidebarMenu class="gap-0.5">
          <UiSidebarMenuItem
            v-for="page in group.pages"
            :key="page.path"
          >
            <UiSidebarMenuButton
              as-child
              size="sm"
              :is-active="route.path === libraryPagePath(page.path)"
            >
              <NuxtLink :to="libraryPagePath(page.path)">
                <span class="truncate">{{ page.title }}</span>
              </NuxtLink>
            </UiSidebarMenuButton>
          </UiSidebarMenuItem>
        </UiSidebarMenu>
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
