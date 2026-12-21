<script setup lang="ts">
import type { Agent } from '@corral/contracts'
import { agentFacts } from '#layers/factory/app/features/agents/utils/agents'

defineProps<{ agent: Agent }>()
const settings = useAgentSettings()
</script>

<template>
  <div class="mx-auto w-full max-w-2xl p-4 sm:p-6">
    <AppCard>
      <template #header>
        <div class="flex items-center gap-3">
          <AgentAvatar
            :name="agent.name"
            :src="agent.avatarUrl"
            size="lg"
          />
          <h1 class="min-w-0 flex-1 truncate text-lg font-semibold">
            {{ agent.name }}
          </h1>
          <AppBadge label="Librarian" />
        </div>
      </template>
      <div class="flex flex-col gap-5">
        <SettingsAgentFields
          :agent="agent"
          :settings="settings"
          hide-name
        />
        <p class="text-sm text-muted-foreground">
          {{ agentFacts(agent) }}
        </p>
        <AppSwitch
          label="Paused"
          :model-value="agent.paused"
          :aria-label="`Pause ${agent.name}`"
          @update:model-value="settings.patchAgent(agent, { paused: $event })"
        />
        <p class="text-sm text-muted-foreground">
          Pausing lets the current turn finish. Sources keep syncing and staging items.
        </p>
        <NuxtLink
          to="/library/sources"
          class="text-sm font-medium text-brand hover:underline"
        >View sources and librarian turns</NuxtLink>
      </div>
    </AppCard>
  </div>
</template>
