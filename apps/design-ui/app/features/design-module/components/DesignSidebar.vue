<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { designProjectsQuery, designSessionsQuery } from '#layers/design/app/queries/design'
import { DESIGN_PATH, designProjectPath, designSessionPath } from '#layers/design/app/utils/design-routes'
import { projectStatus, sessionStatus } from '#layers/design/app/features/design-module/utils/design'

// Design's sidebar beside the module rail: each project's catalog, then the
// sessions still open (not sent, or changed since they were)
const route = useRoute()
const projects = useQuery(designProjectsQuery())
const sessions = useQuery(designSessionsQuery())
const open = computed(() => (sessions.data.value ?? []).filter(s => !s.latestVersion || s.changedSinceVersion))
const inProject = (key: string) => route.path === designProjectPath(key) || route.path.startsWith(`${designProjectPath(key)}/`)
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
                <NuxtLink :to="DESIGN_PATH">
                  <Icon name="i-hugeicons-paint-board" />
                  <span>Catalogs</span>
                </NuxtLink>
              </UiSidebarMenuButton>
            </UiSidebarMenuItem>
          </UiSidebarMenu>
        </nav>
      </UiSidebarGroup>
      <UiSidebarGroup>
        <UiSidebarGroupLabel>Projects</UiSidebarGroupLabel>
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
              <NuxtLink :to="designProjectPath(project.key)">
                <Icon
                  :name="projectStatus(project).spin || project.build?.status === 'failed' || project.setup === 'not_set_up' ? projectStatus(project).icon : 'i-hugeicons-folder-01'"
                  :class="[projectStatus(project).spin && 'animate-spin motion-reduce:animate-none', project.build?.status === 'failed' && 'text-destructive']"
                />
                <span class="truncate">{{ project.name }}</span>
                <span class="ms-auto text-xs text-muted-foreground tabular-nums">{{ project.setup === 'not_set_up' ? '' : project.components }}</span>
              </NuxtLink>
            </UiSidebarMenuButton>
          </UiSidebarMenuItem>
        </UiSidebarMenu>
      </UiSidebarGroup>
      <UiSidebarGroup v-if="open.length">
        <UiSidebarGroupLabel>Open sessions</UiSidebarGroupLabel>
        <UiSidebarMenu
          class="gap-0.5"
          data-testid="design-sessions"
        >
          <UiSidebarMenuItem
            v-for="session in open"
            :key="session.id"
          >
            <UiSidebarMenuButton
              as-child
              :tooltip="session.title"
              :is-active="route.path === designSessionPath(session.id)"
            >
              <NuxtLink :to="designSessionPath(session.id)">
                <Icon
                  :name="sessionStatus(session).icon"
                  :class="sessionStatus(session).spin && 'animate-spin motion-reduce:animate-none'"
                />
                <span class="truncate">{{ session.title }}</span>
              </NuxtLink>
            </UiSidebarMenuButton>
          </UiSidebarMenuItem>
        </UiSidebarMenu>
      </UiSidebarGroup>
    </UiSidebarContent>
  </AppModuleSidebar>
</template>
