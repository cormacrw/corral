<script setup lang="ts">
import type { RunnerInfo } from '@corral/contracts'
import { finishing, runnerState } from '#layers/stable/app/lib/machines'

const props = defineProps<{ runner: RunnerInfo }>()
const state = computed(() => runnerState(props.runner))
const count = computed(() => finishing(props.runner))
</script>

<template>
  <AppBadge
    :label="state.label"
    :color="state.color"
    variant="subtle"
    size="sm"
    data-testid="machine-state"
  />
  <AppBadge
    v-if="runner.paused"
    label="Paused"
    color="warning"
    variant="subtle"
    size="sm"
  />
  <span
    v-if="runner.paused && count"
    class="text-xs text-muted-foreground"
  >Finishing {{ count }} {{ count === 1 ? 'run' : 'runs' }}</span>
  <AppBadge
    v-if="runner.draining"
    label="Draining"
    color="warning"
    variant="subtle"
    size="sm"
  />
  <AppBadge
    v-if="runner.behind && !runner.needsUpdate"
    label="Behind"
    color="warning"
    variant="subtle"
    size="sm"
  />
</template>
