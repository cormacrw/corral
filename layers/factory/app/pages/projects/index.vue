<script setup lang="ts">
import { ADD_PROJECT_PATH, projectPath } from '#layers/factory/app/utils/routes'
// The Projects tab: MobileProjects on mobile (design/mobile.md), a plain
// project list on the web
const shell = useShell()
const device = useDevice()
useSeoMeta({ title: 'Projects · Corral' })
</script>

<template>
  <div
    v-if="device.isMobile.value"
    class="flex min-h-0 min-w-0 flex-1 flex-col"
  >
    <MobileProjects />
  </div>
  <AppPanel v-else>
    <div class="flex flex-col gap-2 p-4">
      <AppButton
        v-for="project in shell.projects"
        :key="project.id"
        :to="projectPath(project.slug)"
        variant="outline"
        color="neutral"
        class="justify-start"
      >
        <ProjectThumbnail
          :project="project"
          :size="24"
        />
        <span class="truncate">{{ project.name }}</span>
        <span
          v-if="project.paused"
          class="ms-auto text-xs text-warning"
        >Paused</span>
      </AppButton>
      <AppButton
        :to="ADD_PROJECT_PATH"
        icon="i-hugeicons-add-01"
        label="Add project"
        variant="ghost"
        color="neutral"
        class="self-start"
      />
    </div>
  </AppPanel>
</template>
