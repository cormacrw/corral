<script setup lang="ts">
import type { RunnerStatus } from '@corral/contracts'

defineProps<{ status: RunnerStatus }>()
</script>

<template>
  <div data-testid="machine-list">
    <p
      v-if="!status.runners.length"
      class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground"
    >
      No machines yet. Add one to start running agents.
    </p>
    <div
      v-else
      class="grid gap-4 sm:grid-cols-2"
    >
      <MachineCard
        v-for="runner in status.runners"
        :key="runner.id"
        :runner="runner"
        :status="status"
      />
    </div>
  </div>
</template>
