<script setup lang="ts">
import { shortSha } from '@corral/core'
import { useMutation } from '@tanstack/vue-query'
import type { RunnerInfo } from '@corral/contracts'
import { updateMachine } from '#layers/stable/app/queries/machines'

// A machine's update state, and Update now while it's behind (D25)
const props = defineProps<{ runner: RunnerInfo }>()
const request = useMutation(updateMachine)
const label = computed(() => {
  const r = props.runner
  if (r.needsUpdate) return 'Update the runner on its host to reconnect'
  if (r.updateState === 'failed') return `Update failed · ${r.updateError || 'Please retry'}`
  if (!r.online && (r.draining || r.updateRequested)) return 'Updating · offline'
  if (r.draining && (r.activeRunCount ?? 0) > 0) return `Draining · ${r.activeRunCount} runs left`
  if (r.updateState === 'building') return 'Building update'
  if (r.updateState) return r.updateState
  if (r.draining) return 'Waiting for updater'
  if (r.behind) return 'Behind server'
  return `Up to date · ${shortSha(r.commit)}`
})
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-2 text-xs"
    aria-live="polite"
  >
    <span :class="runner.updateState === 'failed' ? 'text-destructive' : 'text-muted-foreground'">{{ label }}</span>
    <span
      v-if="runner.behind"
      class="text-muted-foreground"
    >{{ shortSha(runner.commit) }} → {{ shortSha(runner.serverCommit) }}</span>
    <span
      v-if="runner.toolContractReason"
      class="text-destructive"
    >{{ runner.toolContractReason }}</span>
    <AppButton
      v-if="runner.behind && runner.online && !runner.draining"
      label="Update now"
      size="xs"
      variant="soft"
      :loading="request.isPending.value"
      @click="request.mutate(runner.id)"
    />
    <span
      v-if="request.error.value"
      class="text-destructive"
    >{{ request.error.value.message || 'Update request failed' }}</span>
  </div>
</template>
