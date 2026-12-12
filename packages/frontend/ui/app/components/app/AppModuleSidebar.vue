<script setup lang="ts">
import { useSidebar } from '#layers/ui/app/components/ui/sidebar'

// A module's sidebar beside the shell's rail. Collapsed, it's gone entirely
// and the rail stands in for it; hovering the rail slides it out over the
// page without moving the page (useSidebarPeek). Open, it's an ordinary sidebar.
const { state, isMobile } = useSidebar()
const { peeking, hold, release, close } = useSidebarPeek()
const shown = computed(() => !isMobile.value && state.value === 'collapsed' && peeking.value)
// Opening or closing for good ends a peek
watch(state, close)
const route = useRoute()
watch(() => route.fullPath, close)
</script>

<template>
  <UiSidebar
    collapsible="offcanvas"
    :class="['absolute! h-full!', shown && 'left-0! z-30 shadow-xl']"
    :data-peeking="shown ? '' : undefined"
    @mouseenter="hold"
    @mouseleave="release"
  >
    <slot />
    <slot name="footer">
      <UiSidebarFooter>
        <div class="flex items-center justify-end gap-2">
          <AppColorModeButton />
          <UiSidebarTrigger />
        </div>
      </UiSidebarFooter>
    </slot>
    <UiSidebarRail />
  </UiSidebar>
</template>
