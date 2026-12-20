<script setup lang="ts">
import AppBadge from '#layers/ui/app/components/app/AppBadge.vue'
import type { EvidenceState } from '../utils/evidenceRounds'

defineProps<{ item: { state?: EvidenceState, round?: number } }>()
const labels = { 'new': 'New', 'outdated': 'Outdated', 'before-request': 'Before your change request' }
const colors = { 'new': 'success', 'outdated': 'warning', 'before-request': 'neutral' } as const
</script>

<template>
  <AppBadge
    v-if="item.state"
    :data-evidence-state="item.state"
    :color="colors[item.state]"
    variant="subtle"
    size="sm"
  >
    {{ labels[item.state] }}<template v-if="item.state === 'outdated' && item.round !== undefined">
      · Round {{ item.round + 1 }}
    </template>
  </AppBadge>
</template>
