<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { RunnerStatus } from '@corral/contracts'
import { isActiveRun } from '@corral/core'
import { runsQuery } from '#layers/factory/app/queries/runs'
import { runPath } from '#layers/factory/app/utils/routes'
import { duration } from '#layers/factory/app/utils/labels'

definePageMeta({ layout: 'stable' })
const props = defineProps<{ status: RunnerStatus }>()
const route = useRoute()
const runnerId = String(route.params.id)
const runner = computed(() => props.status.runners.find(r => r.id === runnerId))
useSeoMeta({ title: () => `${runner.value?.name ?? 'Machine'} · Stable` })
const now = useNow()
// A live run may have started before the newest page of history.
const active = useQuery(runsQuery({ runnerId, active: true }))
const recent = useQuery(runsQuery({ runnerId }))
const retry = () => Promise.all([active.refetch(), recent.refetch()])
const runs = computed(() => [
  ...active.data.value ?? [],
  ...(recent.data.value ?? []).filter(run => !isActiveRun(run.state) && !active.data.value?.some(a => a.id === run.id)).slice(0, 10)
])
</script>

<template>
  <MachineDetail
    v-if="runner"
    :runner="runner"
    :status="status"
  >
    <AppCard>
      <h2 class="mb-2 font-semibold">
        Factory runs
      </h2>
      <AppLoadError
        v-if="active.error.value || recent.error.value"
        title="Could not load runs"
        :retry="retry"
      />
      <UiSkeleton
        v-else-if="active.isPending.value || recent.isPending.value"
        class="h-12 w-full"
      />
      <p
        v-else-if="!runs.length"
        class="text-muted-foreground"
      >
        No Factory runs on this machine.
      </p>
      <div class="divide-y divide-border">
        <NuxtLink
          v-for="run in runs"
          :key="run.id"
          :to="runPath(run.agentName, run.id)"
          class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 hover:underline"
        >
          <span class="font-medium">{{ run.agentName }}</span>
          <span class="min-w-32 flex-1">{{ run.taskRef }} {{ run.taskTitle ?? run.deliveryTitle ?? run.role }}</span>
          <span>{{ run.state }}</span>
          <span class="text-xs text-muted-foreground">{{ duration(run.startedAt, run.endedAt, now) }} ↗</span>
        </NuxtLink>
      </div>
    </AppCard>
  </MachineDetail>
  <p v-else>
    This machine is no longer listed.
  </p>
</template>
