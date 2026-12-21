<script setup lang="ts">
import { STABLE_SECTIONS } from '#layers/stable/app/utils/stable-routes'

const { isMobile } = useDevice()
</script>

<template>
  <AppModuleLayout
    title="Stable"
    icon="i-hugeicons-barns"
    bar-test-id="stable-bar"
  >
    <template #sidebar>
      <StableSidebar />
    </template>
    <nav
      v-if="isMobile"
      aria-label="Stable"
      class="flex justify-around border-b"
    >
      <NuxtLink
        v-for="section in STABLE_SECTIONS"
        :key="section.to"
        :to="section.to"
        class="flex min-h-11 items-center px-2 text-sm"
        exact-active-class="font-semibold text-brand"
      >
        {{ section.label }}
      </NuxtLink>
    </nav>
    <slot />
  </AppModuleLayout>
</template>
