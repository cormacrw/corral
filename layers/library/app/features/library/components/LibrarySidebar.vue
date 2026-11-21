<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { folderLabel, pageFolders } from '#layers/library/app/features/library/utils/library'
import { libraryPagesQuery, libraryProjectsQuery } from '#layers/library/app/queries/library'
import { LIBRARY_SECTIONS, libraryPagePath, libraryProjectPath } from '#layers/library/app/utils/library-routes'

// Library's sidebar beside the module rail: its places, its projects, and
// the pages of the project you're in by folder; else the top-level pages
const route = useRoute()
const current = computed(() => typeof route.params.project === 'string' ? route.params.project : null)
const projects = useQuery(libraryProjectsQuery())
const pages = useQuery(computed(() => libraryPagesQuery(current.value)))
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
      <UiSidebarGroup v-if="projects.data.value?.length">
        <UiSidebarGroupLabel>Projects</UiSidebarGroupLabel>
        <UiSidebarMenu class="gap-0.5">
          <UiSidebarMenuItem
            v-for="project in projects.data.value"
            :key="project.key"
          >
            <UiSidebarMenuButton
              as-child
              :is-active="current === project.key"
            >
              <NuxtLink :to="libraryProjectPath(project.key)">
                <Icon name="i-hugeicons-folder-library" />
                <span class="truncate">{{ project.name }}</span>
                <span class="ml-auto text-xs text-muted-foreground tabular-nums">{{ project.pages }}</span>
              </NuxtLink>
            </UiSidebarMenuButton>
          </UiSidebarMenuItem>
        </UiSidebarMenu>
      </UiSidebarGroup>
      <UiSidebarGroup
        v-for="group in folders"
        :key="group.folder"
        data-testid="library-folder"
      >
        <UiSidebarGroupLabel>{{ group.folder ? folderLabel(group.folder) : current ? 'Start here' : 'Across projects' }}</UiSidebarGroupLabel>
        <UiSidebarMenu class="gap-0.5">
          <UiSidebarMenuItem
            v-for="page in group.pages"
            :key="page.path"
          >
            <UiSidebarMenuButton
              as-child
              size="sm"
              :is-active="route.path === libraryPagePath(page.project, page.path)"
            >
              <NuxtLink :to="libraryPagePath(page.project, page.path)">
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
