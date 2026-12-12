<script setup lang="ts">
import { ADD_PROJECT_PATH, PROJECT_PAGES, projectPath, SECTIONS } from '#layers/factory/app/utils/routes'

// Factory's sidebar (design/app-shell.md): Home and projects. The Inbox,
// Plan and Settings are in the module rail, agents and machines under
// Stable, and search and your avatar in the shell's header.
const { shell, counts, isActive, isExpanded, toggle } = useSidebarData()
const route = useRoute()

const currentSlug = computed(() => typeof route.params.slug === 'string' ? route.params.slug : null)
const COUNTED = new Set(['board', 'backlog'] as const)
const counted = (page: string): page is 'board' | 'backlog' => COUNTED.has(page as 'board')
</script>

<template>
  <AppModuleSidebar>
    <UiSidebarContent>
      <UiSidebarGroup>
        <nav aria-label="Global">
          <!-- A gap, so neighbouring highlights don't touch -->
          <UiSidebarMenu class="gap-0.5">
            <UiSidebarMenuItem>
              <UiSidebarMenuButton
                as-child
                :tooltip="SECTIONS.home.label"
                :is-active="isActive(SECTIONS.home.to)"
              >
                <NuxtLink
                  :to="SECTIONS.home.to"
                  :aria-current="isActive(SECTIONS.home.to) ? 'page' : undefined"
                >
                  <Icon name="i-hugeicons-home-01" />
                  <span>{{ SECTIONS.home.label }}</span>
                </NuxtLink>
              </UiSidebarMenuButton>
            </UiSidebarMenuItem>
          </UiSidebarMenu>
        </nav>
      </UiSidebarGroup>

      <UiSidebarGroup>
        <UiSidebarGroupLabel>Projects</UiSidebarGroupLabel>
        <UiSidebarGroupAction
          as-child
          title="Add project"
        >
          <NuxtLink
            :to="ADD_PROJECT_PATH"
            aria-label="Add project"
          >
            <Icon name="i-hugeicons-add-01" />
          </NuxtLink>
        </UiSidebarGroupAction>
        <UiSidebarMenu>
          <UiSidebarMenuItem
            v-for="project in shell.projects"
            :key="project.id"
            role="group"
            :aria-label="project.name"
          >
            <UiSidebarMenuButton
              as-child
              :tooltip="project.name"
              :is-active="currentSlug === project.slug"
              class="group-data-[collapsible=icon]:p-1.5!"
            >
              <NuxtLink :to="projectPath(project.slug)">
                <!-- The agent avatars' size, so two initials have room -->
                <ProjectThumbnail
                  :project="project"
                  :size="20"
                />
                <span class="truncate">{{ project.name }}</span>
                <span
                  v-if="project.paused"
                  class="ms-1 shrink-0 text-xs text-warning"
                >Paused</span>
              </NuxtLink>
            </UiSidebarMenuButton>
            <UiSidebarMenuAction
              :aria-expanded="isExpanded(project)"
              :aria-label="`${isExpanded(project) ? 'Collapse' : 'Expand'} ${project.name}`"
              @click="toggle(project)"
            >
              <Icon :name="isExpanded(project) ? 'i-hugeicons-arrow-down-01' : 'i-hugeicons-arrow-right-01'" />
            </UiSidebarMenuAction>
            <UiSidebarMenuSub v-if="isExpanded(project)">
              <UiSidebarMenuSubItem
                v-for="page in PROJECT_PAGES"
                :key="page.page"
              >
                <UiSidebarMenuSubButton
                  as-child
                  :is-active="isActive(projectPath(project.slug, page.page))"
                >
                  <NuxtLink :to="projectPath(project.slug, page.page)">
                    <span>{{ page.label }}</span>
                    <span
                      v-if="counted(page.page)"
                      class="ms-auto text-xs text-muted-foreground"
                    >{{ counted(page.page) && counts.get(project.id)?.[page.page] }}</span>
                  </NuxtLink>
                </UiSidebarMenuSubButton>
              </UiSidebarMenuSubItem>
            </UiSidebarMenuSub>
          </UiSidebarMenuItem>
        </UiSidebarMenu>
      </UiSidebarGroup>
    </UiSidebarContent>
  </AppModuleSidebar>
</template>
