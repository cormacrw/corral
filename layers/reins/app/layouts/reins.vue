<script setup lang="ts">
import FactoryShell from '#layers/factory/app/layouts/default.vue'
import FactoryMobileShell from '#layers/factory/app/layouts/mobile.vue'

// Reins' shell: Factory's, because a conversation opens Factory's tasks and
// plans in its flyout and sheets, under Factory's banners and search. On the
// web it brings its own sidebar of conversations, right of the module rail;
// on a phone it keeps Factory's tab bar, where Reins has a tab.
const device = useDevice()
</script>

<template>
  <FactoryMobileShell v-if="device.isMobile.value">
    <slot />
  </FactoryMobileShell>
  <FactoryShell v-else>
    <template #sidebar>
      <PlanSidebar />
    </template>
    <slot />
  </FactoryShell>
</template>
