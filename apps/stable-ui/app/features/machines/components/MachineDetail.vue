<script setup lang="ts">
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import { cliLoginCommand } from '@corral/contracts/client'
import { CLI_NAMES, gib, runnerRoles, runnerSlots, runnerSlotSource } from '#layers/stable/app/lib/machines'

const props = defineProps<{ runner: RunnerInfo, status: RunnerStatus }>()
const host = computed(() => props.runner.host)
const size = (bytes?: number) => bytes === undefined ? 'Unknown' : `${gib(bytes)} GiB`
const date = (iso: string) => new Date(iso).toLocaleString()
</script>

<template>
  <div class="space-y-4 text-sm wrap-anywhere">
    <header class="flex flex-wrap items-center gap-3">
      <h1 class="text-xl font-semibold">
        {{ runner.name }}
      </h1>
      <MachineBadges :runner="runner" />
      <MachinePause
        class="ml-auto"
        :runner="runner"
        :status="status"
      />
    </header>
    <div class="grid gap-4 sm:grid-cols-2">
      <AppCard>
        <h2 class="mb-2 font-semibold">
          Status
        </h2>
        <p>{{ runner.needsUpdate ? 'Turned away' : runner.online ? 'Connected since' : 'Last connected' }} · {{ date(runner.connectedAt) }}</p>
        <p>Last {{ runner.needsUpdate ? 'attempt' : 'heartbeat' }} · {{ date(runner.lastHeartbeatAt) }}</p>
        <p v-if="host?.startedAt">
          Runner started · {{ date(host.startedAt) }}
        </p>
        <p class="text-muted-foreground">
          {{ runner.enrolled ? 'Joined with a token' : 'Shared token or private network' }}
        </p>
      </AppCard>
      <AppCard>
        <h2 class="mb-2 font-semibold">
          Host
        </h2>
        <template v-if="host?.platform">
          <p>{{ host.platform }} {{ host.arch }} · {{ host.cpuCount }} CPUs · {{ host.cpuModel }}</p>
          <p>Memory · {{ size(host.freeMemory) }} free of {{ size(host.totalMemory) }}</p>
          <p>Disk · {{ size(host.diskFree) }} free of {{ size(host.diskTotal) }} on <code>{{ host.dataDir }}</code></p>
          <p>Load (1, 5, 15 min) · {{ host.load?.map(n => n.toFixed(2)).join(' / ') ?? 'Unknown' }}</p>
        </template>
        <p
          v-else
          data-testid="missing-host"
        >
          Update the runner to report host resources.
        </p>
      </AppCard>
      <AppCard>
        <h2 class="mb-2 font-semibold">
          Capacity
        </h2>
        <p>{{ runnerSlots(runner) }}</p>
        <div class="flex flex-wrap gap-x-3">
          <span
            v-for="(count, app) in runner.slotsInUseByApp"
            :key="app"
          >{{ app === 'reins' ? 'Chat' : app.charAt(0).toUpperCase() + app.slice(1) }} · {{ count }}</span>
        </div>
        <p>Roles · {{ runnerRoles(runner.roles) || 'None' }}</p>
        <p class="mt-1 text-xs text-muted-foreground">
          {{ runnerSlotSource(runner) }}
        </p>
      </AppCard>
      <AppCard>
        <h2 class="mb-2 font-semibold">
          Version
        </h2>
        <p>Runner · <code>{{ runner.commit }}</code></p>
        <p>Stable · <code>{{ runner.serverCommit }}</code></p>
        <p>Protocol {{ runner.protocol }} · Auto-update {{ runner.autoUpdate === undefined ? 'unknown' : runner.autoUpdate ? 'on' : 'off' }}</p>
        <MachineUpdate
          class="mt-1"
          :runner="runner"
        />
      </AppCard>
    </div>
    <AppCard>
      <h2 class="mb-2 font-semibold">
        Logins
      </h2>
      <p v-if="!runner.clis">
        Update the runner to report CLI versions and logins.
      </p>
      <div
        v-for="cli in runner.clis"
        :key="cli.id"
        class="flex flex-wrap items-center gap-2 py-1"
      >
        <AppBadge
          :label="cli.signedIn ? 'Signed in' : 'Signed out'"
          :color="cli.signedIn ? 'success' : 'warning'"
          variant="subtle"
          size="sm"
        />
        <span>{{ CLI_NAMES[cli.id] }} · {{ cli.version ?? 'Not installed' }}</span>
        <code
          v-if="cli.version && !cli.signedIn"
          class="text-xs text-muted-foreground"
        >{{ cliLoginCommand(cli.id) }}</code>
      </div>
    </AppCard>
    <slot />
  </div>
</template>
