<script setup lang="ts">
import { errorText } from '@corral/core'
import { planPath } from '#layers/factory/app/utils/routes'
import type { PlanSession } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { closePlanThread } from '#layers/reins/app/queries/conversations'
import PlanCloseDialog from './PlanCloseDialog.vue'

const props = defineProps<{ session: PlanSession, menu?: boolean }>()
const route = useRoute()
const router = useRouter()
const threads = usePlanThreads()
const toast = useToast()
const open = ref(false)
const closing = useMutation(closePlanThread)
const busy = closing.isPending

async function close() {
  if (busy.value) return
  try {
    await closing.mutateAsync(props.session.id)
    threads.remove(props.session.id)
    open.value = false
    if (route.params.sessionId === props.session.id) await router.push(planPath())
  } catch (e) {
    toast.add({ title: 'Could not close thread', description: errorText(e), color: 'error' })
  }
}
</script>

<template>
  <template v-if="!session.closed">
    <AppDropdownMenu
      v-if="menu"
      :items="[{ label: 'Close thread', icon: 'i-hugeicons-cancel-01', color: 'error', onSelect: () => { open = true } }]"
    >
      <AppButton
        icon="i-hugeicons-more-horizontal"
        variant="ghost"
        color="neutral"
        :aria-label="`Thread menu: ${session.title}`"
      />
    </AppDropdownMenu>
    <AppButton
      v-else
      label="Close thread"
      variant="ghost"
      color="neutral"
      size="sm"
      @click="open = true"
    />
    <PlanCloseDialog
      v-model:open="open"
      :count="1"
      :busy="busy"
      @confirm="close"
    />
  </template>
</template>
