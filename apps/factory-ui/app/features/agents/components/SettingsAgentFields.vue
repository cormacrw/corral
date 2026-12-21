<script setup lang="ts">
import type { Agent, CreateAgentInput } from '@corral/contracts'
import { CHAT_MODELS, type AgentRuntime } from '@corral/core'
import { workerRoles } from '#layers/factory/app/features/agents/utils/agents'
import type { AgentSettings } from '#layers/factory/app/features/agents/composables/useAgentSettings'

// The fields both layouts edit. `compact` sizes them for the desktop row;
// otherwise they're full width. The `after-runtime` slot takes what only one
// layout has there.
const props = defineProps<{ agent: Agent, settings: AgentSettings, compact?: boolean, hideName?: boolean }>()
const { runtimeItems, patchAgent, changeModel, renameAgent, patchWakeInterval } = props.settings
const models = computed(() => CHAT_MODELS[props.agent.runtime as AgentRuntime] ?? [])
</script>

<template>
  <AppFormField
    v-if="!hideName"
    v-slot="{ id }"
    label="Name"
  >
    <AppInput
      :id="id"
      :model-value="agent.name"
      :maxlength="80"
      :size="compact ? 'xs' : 'lg'"
      :class="compact ? 'w-32' : 'w-full'"
      @change="renameAgent(agent, $event)"
    />
  </AppFormField>
  <AppFormField
    v-if="agent.role !== 'pm' && agent.role !== 'librarian'"
    v-slot="{ id }"
    label="Role"
  >
    <AppSelectMenu
      :id="id"
      :model-value="agent.role"
      :items="workerRoles"
      :disabled="agent.activeRuns > 0"
      :search-input="false"
      :class="compact ? 'w-32' : 'w-full'"
      @update:model-value="$event !== agent.role && patchAgent(agent, { role: $event as CreateAgentInput['role'] })"
    />
  </AppFormField>
  <AppFormField
    v-slot="{ id }"
    label="Runtime"
    :help="agent.activeRuns > 0 ? 'Changes once its runs end' : undefined"
  >
    <AppSelectMenu
      :id="id"
      :model-value="agent.runtime"
      :items="runtimeItems(agent)"
      :disabled="agent.activeRuns > 0"
      :class="compact ? 'w-28' : 'w-full'"
      @update:model-value="$event !== agent.runtime && patchAgent(agent, { runtime: $event as AgentRuntime })"
    />
  </AppFormField>
  <AppFormField
    v-slot="{ id }"
    label="Model"
  >
    <AppSelectMenu
      v-if="agent.role === 'librarian'"
      :id="id"
      :model-value="models.find(item => item.id === agent.model)?.id ?? null"
      :items="[{ id: null, label: 'CLI default' }, ...models]"
      value-key="id"
      :class="compact ? 'w-44' : 'w-full'"
      @update:model-value="patchAgent(agent, { model: $event as string | null })"
    />
    <AppInput
      v-else
      :id="id"
      :model-value="agent.model ?? ''"
      placeholder="CLI default"
      :maxlength="200"
      :disabled="agent.activeRuns > 0"
      :size="compact ? 'xs' : 'lg'"
      :class="compact ? 'w-36' : 'w-full'"
      @change="changeModel(agent, $event)"
    />
  </AppFormField>
  <slot name="after-runtime" />
  <AppFormField
    v-if="agent.role !== 'pm' && agent.role !== 'librarian'"
    label="Wake interval (min)"
    help="Blank: every check"
  >
    <AppNumberInput
      :model-value="agent.wakeIntervalSeconds === null ? null : agent.wakeIntervalSeconds / 60"
      :min="1"
      placeholder="None"
      :aria-label="`Wake interval for ${agent.name} in minutes`"
      :class="compact ? 'w-28' : 'w-full'"
      @update:model-value="patchWakeInterval(agent, $event)"
    />
  </AppFormField>
</template>
