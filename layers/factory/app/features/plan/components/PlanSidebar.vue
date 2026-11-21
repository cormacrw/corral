<script setup lang="ts">
import { planPath } from '#layers/factory/app/utils/routes'

// Plan's sidebar beside the module rail: a new conversation, then the open ones
const route = useRoute()
const { sessions } = useOpenPlanSessions()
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
        <ShellThreads :nested="false" />
        <p
          v-if="!sessions.length"
          class="px-2 text-xs text-muted-foreground"
        >
          None open. A conversation you start, or open from the Inbox, shows here.
        </p>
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
