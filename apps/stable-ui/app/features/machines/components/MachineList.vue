<script setup lang="ts">
import type { RunnerStatus } from '@corral/contracts'
import { runnerRoles, runnerSlots, runnerSlotSource, runnerState, runtimeLabel } from '#layers/stable/app/lib/machines'

// Every machine Stable knows (design/settings.md, Runner): its state, slots
// in use, runtimes and roles, and its update. Offline machines stay listed
// until forgotten, and one turned away for an old protocol shows the version
// the service expects.
const props = defineProps<{ status: RunnerStatus }>()
const rows = computed(() => props.status.runners.map(runner => ({ runner, state: runnerState(runner) })))
</script>

<template>
  <div
    class="flex flex-col divide-y divide-border"
    data-testid="machine-list"
  >
    <p
      v-if="!rows.length"
      class="py-2 text-sm text-muted-foreground"
    >
      No machines yet. Add one to start running agents.
    </p>
    <div
      v-for="{ runner, state } in rows"
      :key="runner.id"
      class="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
      data-testid="machine-row"
    >
      <Icon
        name="i-hugeicons-server-stack-01"
        class="mt-0.5 size-5 shrink-0 text-muted-foreground"
      />
      <div class="min-w-0 flex-1">
        <p class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-foreground">{{ runner.name }}</span>
          <AppBadge
            :label="state.label"
            :color="state.color"
            variant="subtle"
            size="sm"
            data-testid="machine-state"
          />
        </p>
        <p
          v-if="runner.needsUpdate"
          class="text-xs text-warning"
        >
          Speaks protocol {{ runner.protocol }}; this server expects protocol {{ status.protocol }}. Update the runner to reconnect.
        </p>
        <p
          v-else
          class="text-xs text-muted-foreground"
          data-testid="machine-slots"
        >
          {{ runnerSlots(runner) }}
          · {{ runner.runtimes.map(runtimeLabel).join(', ') || 'no signed-in CLI' }}
          · {{ runnerRoles(runner.roles) || 'no roles' }}
        </p>
        <p class="text-xs text-muted-foreground">
          {{ runnerSlotSource(runner) }}
        </p>
        <p class="text-xs text-muted-foreground">
          {{ runner.needsUpdate ? 'Turned away' : 'Last heartbeat' }} <TimeAgo :at="runner.lastHeartbeatAt" />
        </p>
        <MachineUpdate
          v-if="!runner.needsUpdate || runner.behind"
          :runner="runner"
        />
      </div>
      <MachineForget
        v-if="!runner.online"
        :runner="runner"
        class="shrink-0"
      />
    </div>
  </div>
</template>
