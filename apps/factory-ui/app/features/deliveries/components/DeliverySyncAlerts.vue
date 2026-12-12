<script setup lang="ts">
import { errorText } from '@corral/core'
import type { DeliverySync } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { retryDeliverySync } from '#layers/factory/app/queries/deliveries'
import { DELIVERY_CONFLICT_PENDING, deliveryStoppedLabel } from '#layers/factory/app/utils/labels'

// What's holding a delivery back: other deliveries it waits on, and its branch's state
const props = defineProps<{ parentId: string, waiting: { title: string }[], sync: DeliverySync | null }>()
const toast = useToast()
const retry = useMutation(retryDeliverySync)
const fileList = (files: string[]) => files.length ? `: ${files.join(', ')}` : ''
async function retrySync() {
  try {
    await retry.mutateAsync({ id: props.parentId })
  } catch (e) {
    toast.add({ title: 'Could not retry', description: errorText(e), color: 'error' })
  }
}
</script>

<template>
  <AppAlert
    v-if="waiting.length"
    class="shrink-0"
    color="warning"
    variant="subtle"
    :title="`Waiting on ${waiting.map(e => e.title).join(', ')}`"
  />
  <AppAlert
    v-if="sync?.state === 'conflict_pending'"
    class="shrink-0"
    color="neutral"
    variant="subtle"
    :title="DELIVERY_CONFLICT_PENDING"
    :description="`Review carries on. A developer resolves it once, when the task's PR is approved${fileList(sync.files)}.`"
  />
  <DeliveryFixAlert
    v-else-if="sync?.state === 'fixing'"
    class="shrink-0"
    :sync="sync"
  />
  <AppAlert
    v-else-if="sync?.state === 'deciding'"
    class="shrink-0"
    color="warning"
    variant="subtle"
    title="This rebase needs your decision"
    :description="`${sync.question} It's in your Inbox. The rebase resumes when you answer.`"
  />
  <AppAlert
    v-else-if="sync?.state === 'failed'"
    class="shrink-0"
    color="error"
    variant="subtle"
    :title="deliveryStoppedLabel(sync.fix)"
    :description="sync.error"
    :actions="[{ label: 'Retry', loading: retry.isPending.value, onClick: retrySync }]"
  />
</template>
