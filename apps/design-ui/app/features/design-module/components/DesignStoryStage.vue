<script setup lang="ts">
import type { Component } from 'vue'
import type { CatalogStory } from '#layers/design/app/queries/types'
import AppAlert from '#layers/ui/app/components/app/AppAlert.vue'
import AppAvatar from '#layers/ui/app/components/app/AppAvatar.vue'
import AppBadge from '#layers/ui/app/components/app/AppBadge.vue'
import AppButton from '#layers/ui/app/components/app/AppButton.vue'
import AppInput from '#layers/ui/app/components/app/AppInput.vue'
import AppSwitch from '#layers/ui/app/components/app/AppSwitch.vue'
import AppTabs from '#layers/ui/app/components/app/AppTabs.vue'
import AgentAvatar from '#layers/factory/app/components/shared/AgentAvatar.vue'
import StatTile from '#layers/factory/app/components/shared/StatTile.vue'
import StatusBadge from '#layers/factory/app/components/shared/StatusBadge.vue'
import RunSystemDivider from '#layers/factory/app/features/runs/components/RunSystemDivider.vue'

// Prototype only: stands in for the catalog viewer. The real preview is the
// project's own bundle in a sandboxed iframe (DesignStoryFrame); the prototype
// has no bundle to load, and D20's preview forbids nested frames, so it
// mounts the real component with the story's props instead.
const props = defineProps<{ componentId: string, story: CatalogStory }>()
const COMPONENTS: Record<string, Component> = {
  'app-alert': AppAlert, 'app-avatar': AppAvatar, 'app-badge': AppBadge, 'app-button': AppButton, 'app-input': AppInput, 'app-switch': AppSwitch, 'app-tabs': AppTabs,
  // The Mobile app's fixture components, drawn with the nearest Corral one
  'primary-button': AppButton, 'trip-status-badge': AppBadge, 'rider-avatar': AppAvatar,
  'agent-avatar': AgentAvatar, 'stat-tile': StatTile, 'status-badge': StatusBadge, 'run-system-divider': RunSystemDivider
}
const is = computed(() => COMPONENTS[props.componentId])
</script>

<template>
  <component
    :is="is"
    v-if="is"
    v-bind="story.props"
  />
  <span
    v-else
    class="text-sm text-muted-foreground"
  >{{ story.title }}</span>
</template>
