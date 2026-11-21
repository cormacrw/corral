<script setup lang="ts">
import { SECTIONS, settingsSection } from '#layers/factory/app/utils/routes'

// The Settings frame around every section: a page header on mobile, which
// List, Agents and Runners replace with their own edge-to-edge layouts. On
// desktop the sections are in the Settings sidebar (SettingsSidebar).
const route = useRoute()
const { isMobile } = useDevice()
const fullBleed = computed(() => {
  const path = route.path.replace(/\/$/, '')
  return isMobile.value && (path === SECTIONS.settings.to || Boolean(settingsSection(path.split('/')[2])?.fullBleed))
})
</script>

<template>
  <AppPanel>
    <MobilePageHeader v-if="isMobile && !fullBleed" />
    <div :class="fullBleed ? '' : ['mx-auto flex w-full max-w-[880px] gap-8 max-[800px]:flex-col', isMobile ? 'p-4' : 'p-6']">
      <div :class="fullBleed ? '' : 'flex min-w-0 max-w-[880px] flex-1 flex-col gap-6'">
        <slot />
      </div>
    </div>
  </AppPanel>
</template>
