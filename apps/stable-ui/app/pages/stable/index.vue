<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { stableStatusQuery } from '#layers/stable/app/queries/machines'

// Machines: every machine in Stable, how busy it is and whether it's current
definePageMeta({ layout: 'stable' })
useSeoMeta({ title: 'Machines · Stable' })

const status = useQuery(stableStatusQuery())
const summary = computed(() => {
  const runners = status.data.value?.runners ?? []
  if (!runners.length) return 'No machines yet'
  let online = 0
  let slots = 0
  let busy = 0
  for (const r of runners) {
    if (!r.online) continue
    online++
    slots += r.slots
    busy += r.slotsInUse
  }
  return `${online} of ${runners.length} online · ${busy} of ${slots} slots in use`
})
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 sm:p-6">
    <div class="flex flex-wrap items-center gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="text-lg font-semibold">
          Machines
        </h1>
        <p
          class="text-sm text-muted-foreground"
          data-testid="machines-summary"
        >
          {{ status.data.value ? summary : 'Loading…' }}
        </p>
      </div>
      <MachineAdd />
    </div>

    <AppLoadError
      v-if="status.error.value && !status.data.value"
      title="Could not load the machines"
      :description="status.error.value.message"
      :retry="() => status.refetch()"
    />
    <div
      v-else-if="status.isPending.value"
      class="grid gap-4 sm:grid-cols-2"
    >
      <UiSkeleton
        v-for="n in 2"
        :key="n"
        class="h-56 w-full rounded-xl"
      />
    </div>
    <MachineList
      v-else-if="status.data.value"
      :status="status.data.value"
    />
    <p class="text-xs text-muted-foreground">
      Each machine keeps clones, worktrees and its spool in its own data directory, set by its configuration (a Docker volume when deployed). Open a machine to see its resources, logins and runs.
    </p>
  </div>
</template>
