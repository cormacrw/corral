<script setup lang="ts">
import type { RunnerStatus } from '@corral/contracts'
import { runnerRoles, runnerSlots, runtimeLabel } from '#layers/stable/app/lib/machines'
import { machinePath } from '#layers/stable/app/utils/stable-routes'

defineProps<{ status: RunnerStatus }>()
</script>

<template>
  <div
    class="flex flex-col divide-y divide-border"
    data-testid="machine-list"
  >
    <p
      v-if="!status.runners.length"
      class="py-2 text-sm text-muted-foreground"
    >
      No machines yet. Add one to start running agents.
    </p>
    <div
      v-for="runner in status.runners"
      :key="runner.id"
      class="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
      data-testid="machine-row"
    >
      <NuxtLink
        :to="machinePath(runner.id)"
        class="group min-w-0 flex-1 space-y-1 text-xs text-muted-foreground"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-sm font-semibold wrap-anywhere text-foreground group-hover:underline">{{ runner.name }}</span>
          <MachineBadges :runner="runner" />
        </div>
        <p v-if="runner.needsUpdate">
          Protocol {{ runner.protocol }} · Update to protocol {{ status.protocol }} to reconnect
        </p>
        <template v-else>
          <div
            class="flex flex-wrap items-center gap-2"
            data-testid="machine-slots"
          >
            <progress
              v-if="runner.online"
              class="h-2 w-20 accent-primary"
              :max="runner.slots"
              :value="runner.slotsInUse"
            />
            {{ runnerSlots(runner) }}
          </div>
          <p>{{ runner.runtimes.map(runtimeLabel).join(', ') || 'No signed-in CLI' }} · {{ runnerRoles(runner.roles) || 'No roles' }}</p>
        </template>
      </NuxtLink>
      <div class="flex flex-col items-end gap-1 sm:flex-row">
        <MachinePause
          :runner="runner"
          :status="status"
        />
        <MachineForget
          v-if="!runner.online"
          :runner="runner"
        />
      </div>
    </div>
  </div>
</template>
