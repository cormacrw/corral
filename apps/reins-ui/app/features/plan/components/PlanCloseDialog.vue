<script setup lang="ts">
import { usePlanRunner } from '#layers/reins/app/features/plan/composables/usePlanRunner'

defineProps<{ count: number, busy: boolean }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ confirm: [] }>()
const { pm } = usePlanRunner()
const device = useDevice()
const AppDrawer = resolveComponent('AppDrawer')
const AppModal = resolveComponent('AppModal')
</script>

<template>
  <component
    :is="device.isMobile.value ? AppDrawer : AppModal"
    v-model:open="open"
    :title="count > 1 ? `Close all ${count} threads?` : 'Close this thread?'"
    :description="`This discards each thread’s Draft tasks and unapproved plan and stops any running ${pm?.name ?? 'PM'} turn. Tasks already on the board or in the Backlog are kept.`"
    :dismissible="!busy"
  >
    <template #body>
      <div class="flex justify-end gap-2 pb-[env(safe-area-inset-bottom)]">
        <AppButton
          label="Cancel"
          color="neutral"
          variant="outline"
          :disabled="busy"
          @click="open = false"
        />
        <AppButton
          :label="count > 1 ? 'Close all' : 'Close thread'"
          color="error"
          :loading="busy"
          @click="emit('confirm')"
        />
      </div>
    </template>
  </component>
</template>
