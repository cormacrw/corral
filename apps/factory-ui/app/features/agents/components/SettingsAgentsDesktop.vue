<script setup lang="ts">
import { agentPath } from '#layers/factory/app/utils/routes'
import { ROLE_LABELS } from '@corral/core'
import type { AgentSettings } from '#layers/factory/app/features/agents/composables/useAgentSettings'
import { agentFacts, agentLimit } from '#layers/factory/app/features/agents/utils/agents'
import { runtimeLabel } from '#layers/factory/app/utils/labels'

const props = defineProps<{ settings: AgentSettings }>()
defineEmits<{ add: [] }>()
const { agents, patchAgent, saveAvatar } = props.settings
</script>

<template>
  <AppCard>
    <template #header>
      <div class="flex items-start gap-3">
        <div class="flex-1">
          <h1 class="font-medium">
            Agents
          </h1>
          <p class="text-xs text-muted-foreground">
            Shared by every project. Each runs through your local CLI login; Corral never sees your credentials.
          </p>
        </div>
        <AppButton
          label="Add agent"
          icon="i-hugeicons-add-01"
          size="sm"
          data-testid="add-agent"
          @click="$emit('add')"
        />
      </div>
    </template>
    <ul class="divide-y divide-border">
      <li
        v-for="agent in agents"
        :key="agent.id"
        class="flex flex-wrap items-center gap-3 py-3"
      >
        <div class="w-60 min-w-0">
          <div class="flex items-center gap-2">
            <NuxtLink
              :to="agentPath(agent.name)"
              class="truncate font-semibold text-brand hover:underline"
            >{{ agent.name }}</NuxtLink>
            <AppBadge
              :label="ROLE_LABELS[agent.role]"
              color="primary"
              variant="subtle"
              size="xs"
            />
          </div>
          <p class="text-xs text-muted-foreground">
            <template v-if="agent.role === 'librarian'">
              {{ agentFacts(agent) }}
            </template>
            <template v-else>
              <span data-testid="agent-runtime-label">{{ runtimeLabel(agent.runtime) }}</span> · {{ agentLimit(agent) }} · <span class="font-mono">.corral/agents/{{ agent.role }}.md</span>
            </template>
          </p>
          <AvatarUpload
            :name="agent.name"
            :avatar-url="agent.avatarUrl"
            size="lg"
            class="mt-2"
            :save="(image: Blob) => saveAvatar(agent, image)"
            :remove="() => saveAvatar(agent, null)"
          />
        </div>
        <div class="flex min-w-0 flex-1 basis-[32rem] flex-wrap items-start gap-3">
          <SettingsAgentFields
            :agent="agent"
            :settings="settings"
            compact
          >
            <template #after-runtime>
              <ConcurrencyField
                v-if="agent.role !== 'pm' && agent.role !== 'librarian'"
                :agent="agent"
              />
            </template>
          </SettingsAgentFields>
          <AppFormField label="Paused">
            <AppSwitch
              :model-value="agent.paused"
              :aria-label="`Pause ${agent.name}`"
              @update:model-value="patchAgent(agent, { paused: $event })"
            />
          </AppFormField>
        </div>
      </li>
    </ul>
  </AppCard>
</template>
