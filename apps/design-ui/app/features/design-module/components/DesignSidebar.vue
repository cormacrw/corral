<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { DesignProject } from '@corral/contracts'
import { designProjectsQuery } from '#layers/design/app/queries/design'
import { DESIGN_PATH, designProjectPath } from '#layers/design/app/utils/design-routes'
import { projectStatus } from '#layers/design/app/features/design-module/utils/design'

// Design's sidebar beside the module rail: each project's catalog with its
// component count. A project's icon says when its catalog needs a look: a
// spinner while it builds, a red alert after a failed build, a cog when the
// project declares no catalog build.
const route = useRoute()
const projects = useQuery(designProjectsQuery())
const inProject = (key: string) => route.path === designProjectPath(key) || route.path.startsWith(`${designProjectPath(key)}/`)
function icon(project: DesignProject) {
  const status = projectStatus(project)
  if (status.key === 'building') return { name: status.icon, class: 'animate-spin motion-reduce:animate-none' }
  if (status.key === 'failed') return { name: status.icon, class: 'text-destructive' }
  if (status.key === 'not_set_up') return { name: status.icon, class: '' }
  return { name: 'i-hugeicons-folder-01', class: '' }
}
</script>

<template>
  <AppModuleSidebar>
    <UiSidebarContent>
      <UiSidebarGroup>
        <nav aria-label="Design">
          <UiSidebarMenu class="gap-0.5">
            <UiSidebarMenuItem>
              <UiSidebarMenuButton
                as-child
                tooltip="Catalogs"
                :is-active="route.path === DESIGN_PATH"
              >
                <NuxtLink
                  :to="DESIGN_PATH"
                  :aria-current="route.path === DESIGN_PATH ? 'page' : undefined"
                >
                  <Icon name="i-hugeicons-paint-board" />
                  <span>Catalogs</span>
                </NuxtLink>
              </UiSidebarMenuButton>
            </UiSidebarMenuItem>
          </UiSidebarMenu>
        </nav>
      </UiSidebarGroup>
      <UiSidebarGroup v-if="projects.data.value?.length">
        <UiSidebarGroupLabel>Projects</UiSidebarGroupLabel>
        <nav aria-label="Projects">
          <UiSidebarMenu
            class="gap-0.5"
            data-testid="design-projects"
          >
            <UiSidebarMenuItem
              v-for="project in projects.data.value"
              :key="project.key"
            >
              <UiSidebarMenuButton
                as-child
                :tooltip="project.name"
                :is-active="inProject(project.key)"
              >
                <NuxtLink
                  :to="designProjectPath(project.key)"
                  :aria-current="route.path === designProjectPath(project.key) ? 'page' : undefined"
                  data-testid="design-sidebar-project"
                >
                  <Icon
                    :name="icon(project).name"
                    :class="icon(project).class"
                  />
                  <span class="truncate">{{ project.name }}</span>
                  <span
                    v-if="project.setup === 'declared'"
                    class="ms-auto text-xs text-muted-foreground tabular-nums"
                  >{{ project.components }}</span>
                </NuxtLink>
              </UiSidebarMenuButton>
            </UiSidebarMenuItem>
          </UiSidebarMenu>
        </nav>
      </UiSidebarGroup>
    </UiSidebarContent>
  </AppModuleSidebar>
</template>
