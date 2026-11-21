<script setup lang="ts">
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import type { RunnerInfo } from '@corral/contracts'
import { forgetMachine } from '#layers/stable/app/queries/machines'

// Forget an offline machine, after a confirm. Stable refuses while it's
// online, which the dialog says if it reconnected in the meantime.
const props = defineProps<{ runner: RunnerInfo }>()
const open = ref(false)
const forget = useMutation(forgetMachine(useQueryClient()))

function confirm() {
  forget.mutate(props.runner.id, { onSuccess: () => (open.value = false) })
}
watch(open, (next) => {
  if (next) forget.reset()
})
</script>

<template>
  <div>
    <AppButton
      label="Forget"
      icon="i-hugeicons-delete-02"
      size="xs"
      variant="ghost"
      color="neutral"
      @click="open = true"
    />
    <AppModal
      v-model:open="open"
      :title="`Forget ${runner.name}?`"
      description="Stable stops listing it. To use it again, add it as a new machine."
    >
      <template #body>
        <AppAlert
          v-if="forget.error.value"
          color="error"
          variant="subtle"
          icon="i-hugeicons-alert-circle"
          :title="forget.error.value.message"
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
          label="Forget machine"
          color="error"
          :loading="forget.isPending.value"
          @click="confirm"
        />
      </template>
    </AppModal>
  </div>
</template>
