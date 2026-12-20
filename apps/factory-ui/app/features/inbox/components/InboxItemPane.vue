<script setup lang="ts">
import type { InboxPanelContext } from '#layers/factory/app/features/inbox/composables/useInboxPanel'
import { useInboxView, type DeliveryInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxView'
import { useInboxThreads } from '#layers/factory/app/features/inbox/composables/useInboxThreads'

// The pane the selected item's kind needs (utils/inbox-kinds.ts), on either
// layout. A phone shows a Reins conversation as a screen of its own, around this.
// The default slot is what shows with nothing selected.
const props = defineProps<{ ctx: InboxPanelContext, deliveryItem: DeliveryInboxItem | null, deliveryGone?: boolean, mobile?: boolean }>()
const { selected, moveToNext } = useInboxView()
const threads = useInboxThreads()
const panel = ref<{ send: () => Promise<boolean> } | null>(null)
defineExpose({ send: () => panel.value?.send() ?? Promise.resolve(false) })
</script>

<template>
  <InboxDeliveryPanel
    v-if="props.deliveryItem"
    :key="props.deliveryItem.id"
    :item="props.deliveryItem"
    :gone="props.deliveryGone"
    :mobile="props.mobile"
    @resolved="moveToNext"
  />
  <InboxRunnerUpdate
    v-else-if="selected?.type === 'runner_update'"
    :item="selected"
  />
  <InboxNotice
    v-else-if="selected?.type === 'release_notes' || selected?.type === 'pm_message'"
    :item="selected"
  />
  <!-- Reins' conversations, in Reins' pane -->
  <component
    :is="threads.pane"
    v-else-if="selected?.type === 'plan_thread' && threads"
    :item="selected"
  />
  <InboxPanel
    v-else-if="selected"
    ref="panel"
    :ctx="props.ctx"
    :mobile="props.mobile"
  />
  <slot v-else />
</template>
