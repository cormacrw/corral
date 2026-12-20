<script setup lang="ts">
import { computed } from 'vue'
import { CHAT_MODELS, type AgentRuntime } from '@corral/core'

const props = defineProps<{ runtime: AgentRuntime, disabled?: boolean }>()
const model = defineModel<string | null>({ required: true })
const items = computed(() => [{ id: null, label: 'Default' }, ...CHAT_MODELS[props.runtime]])
</script>

<template>
  <AppSelectMenu
    :model-value="model"
    :items="items"
    :disabled="props.disabled"
    value-key="id"
    size="xs"
    variant="ghost"
    aria-label="Model"
    content-class="w-64 max-w-[calc(100vw-2rem)]"
    class="w-auto min-w-0 max-w-48 rounded-full"
    @update:model-value="model = $event as string | null"
  />
</template>
