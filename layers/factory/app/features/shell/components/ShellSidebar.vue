<script setup lang="ts">
import { planAttention } from '#layers/factory/app/features/plan/utils/plan-attention'
import { ADD_PROJECT_PATH, PROJECT_PAGES, projectPath, SECTIONS } from '#layers/factory/app/utils/routes'

// Factory's sidebar (design/app-shell.md): Home, Plan and projects. The
// Inbox and Settings are in the module rail, agents and machines under
// Stable, and search and your avatar in the shell's header.
const { shell, counts, isActive, isExpanded, toggle } = useSidebarData()
const { sessions: threads } = useOpenPlanSessions()
const route = useRoute()

const attentionCount = computed(() => threads.value.filter(s => planAttention(s)).length)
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
            <ShellNavItem
              :to="SECTIONS.home.to"
              :label="SECTIONS.home.label"
              icon="i-hugeicons-home-01"
              :active="isActive(SECTIONS.home.to)"
            />
            <ShellNavItem
              :to="SECTIONS.plan.to"
              :label="SECTIONS.plan.label"
              icon="i-hugeicons-message-01"
              :active="isActive(SECTIONS.plan.to)"
              :badge="attentionCount"
              :badge-label="`${attentionCount} threads need attention`"
            />
            <ShellThreads />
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

    <UiSidebarFooter>
      <div class="flex items-center justify-end gap-2">
        <AppColorModeButton />
        <UiSidebarTrigger />
      </div>
    </UiSidebarFooter>
    <UiSidebarRail />
  </AppModuleSidebar>
</template>
