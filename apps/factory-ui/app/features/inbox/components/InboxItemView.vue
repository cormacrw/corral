<script setup lang="ts">
import { useInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxItem'

// The selected Inbox item (design/inbox.md). The item's data and actions are
// useInboxItem's.
const device = useDevice()
const { ctx, panelView, deliveryItem, deliveryGone } = useInboxItem()
</script>

<template>
  <InboxMobileItem
    v-if="device.isMobile.value"
    ref="panelView"
    :delivery-item="deliveryItem"
    :delivery-gone="deliveryGone"
    :ctx="ctx"
  />
  <InboxItemPane
    v-else
    ref="panelView"
    :ctx="ctx"
    :delivery-item="deliveryItem"
    :delivery-gone="deliveryGone"
  >
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <InboxEmpty />
    </div>
  </InboxItemPane>
</template>
