<script lang="ts">
import { computed } from 'vue'
import { planPath, planThreadPath } from '#layers/factory/app/utils/routes'
import { planAttention } from '#layers/reins/app/features/plan/utils/plan-attention'

const STATUS_DOT: Record<string, string> = { needs_approval: 'bg-primary', question: 'bg-info', failed: 'bg-destructive' }
</script>

<script setup lang="ts">
// Plan's sidebar beside the module rail: a new conversation, then the open ones
const route = useRoute()
const shell = useShell()
const { active, sessions, remove: closeThread } = useOpenPlanSessions()

const rows = computed(() => {
  const projectsById = new Map(shell.projects.map(p => [p.id, p]))
  return sessions.value.map(thread => ({
    thread,
    project: thread.projectId === null ? null : projectsById.get(thread.projectId) ?? null,
    attention: planAttention(thread)
  }))
})
</script>

<template>
  <AppModuleSidebar>
    <UiSidebarHeader>
      <UiSidebarMenu>
        <UiSidebarMenuItem>
          <UiSidebarMenuButton
            as-child
            :is-active="route.path === planPath()"
          >
            <NuxtLink :to="planPath()">
              <Icon name="i-hugeicons-pencil-edit-02" />
              <span>New conversation</span>
            </NuxtLink>
          </UiSidebarMenuButton>
        </UiSidebarMenuItem>
      </UiSidebarMenu>
    </UiSidebarHeader>
    <UiSidebarContent>
      <UiSidebarGroup>
        <UiSidebarGroupLabel>Conversations</UiSidebarGroupLabel>
        <div
          v-if="rows.length"
          aria-label="Open chats"
          class="flex flex-col gap-0.5"
        >
          <div
            v-for="{ thread, project, attention } in rows"
            :key="thread.id"
            :class="['group/thread flex min-w-0 items-center rounded-md hover:bg-sidebar-accent', active === thread.id && 'bg-sidebar-accent text-brand']"
            data-testid="plan-thread"
          >
            <NuxtLink
              :to="planThreadPath(thread.id)"
              :title="thread.title"
              :aria-current="active === thread.id ? 'page' : undefined"
              class="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm"
            >
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span :class="['truncate', attention && 'font-semibold text-foreground']">{{ thread.title }}</span>
                <span
                  v-if="thread.projectId === null"
                  class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                >
                  <Icon
                    name="i-hugeicons-globe-02"
                    class="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span class="truncate">Global</span>
                </span>
                <span
                  v-else-if="project"
                  class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                >
                  <ProjectThumbnail
                    :project="project"
                    :size="14"
                  />
                  <span class="truncate">{{ project.name }}</span>
                </span>
              </span>
              <Icon
                v-if="thread.activeRunId"
                name="i-hugeicons-loading-03"
                class="size-3.5 shrink-0 animate-spin text-muted-foreground"
                aria-label="Juno is working"
              />
              <AppTooltip
                v-else-if="attention"
                :text="attention"
              >
                <span
                  :aria-label="attention"
                  :class="['size-2 shrink-0 rounded-full', STATUS_DOT[thread.status] ?? 'bg-foreground']"
                />
              </AppTooltip>
            </NuxtLink>
            <AppButton
              icon="i-hugeicons-cancel-01"
              size="xs"
              variant="ghost"
              color="neutral"
              :aria-label="`Close ${thread.title}`"
              class="me-1 shrink-0 opacity-0 group-hover/thread:opacity-100 group-focus-within/thread:opacity-100 focus-visible:opacity-100"
              @click="closeThread(thread.id)"
            />
          </div>
        </div>
        <p
          v-else
          class="px-2 text-xs text-muted-foreground"
        >
          None open. A conversation you start, or open from the Inbox, shows here.
        </p>
      </UiSidebarGroup>
    </UiSidebarContent>
  </AppModuleSidebar>
</template>
