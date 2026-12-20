<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import { uncoveredRoles } from '#layers/stable/app/lib/machines'
import { setMachinePaused } from '#layers/stable/app/queries/machines'

const props = defineProps<{ runner: RunnerInfo, status: RunnerStatus }>()
const request = useMutation(setMachinePaused)
const open = ref(false)
function ask() {
  request.reset()
  open.value = true
}
const action = computed(() => props.runner.paused ? 'Resume' : 'Pause')
const roles = computed(() => uncoveredRoles(props.runner, props.status.runners))
// A change from another tab must never reverse the action being confirmed.
watch(action, () => (open.value = false))
function confirm() {
  request.mutate({ id: props.runner.id, paused: !props.runner.paused }, { onSuccess: () => (open.value = false) })
}
</script>

<template>
  <div>
    <AppButton
      :label="action"
      size="sm"
      color="neutral"
      variant="outline"
      @click="ask"
    />
    <AppModal
      v-model:open="open"
      :title="`${action} ${runner.name}?`"
      :description="runner.paused ? 'Running work will finish. This machine can take new work when online and ready.' : 'Running work will finish. No new work will start on this machine until you resume it, even after a restart.'"
    >
      <template #body>
        <AppAlert
          v-if="roles.length"
          color="warning"
          title="No other online machine can take these roles"
          :description="roles.map(role => role === 'pm' ? 'pm (Chat and Library)' : role).join(', ')"
        />
        <AppAlert
          v-if="request.error.value"
          color="error"
          :title="request.error.value.message"
        />
      </template>
      <template #footer>
        <AppButton
          label="Cancel"
          color="neutral"
          variant="outline"
          @click="open = false"
        />
        <AppButton
          :label="`${action} machine`"
          :loading="request.isPending.value"
          @click="confirm"
        />
      </template>
    </AppModal>
  </div>
</template>
