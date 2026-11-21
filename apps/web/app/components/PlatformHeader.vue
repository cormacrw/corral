<script setup lang="ts">
// The header across every module on the web, above the module rail: the
// product's name lives here, and each module's sidebar names the module
// (.corral/wiki/frontend-structure.md)
</script>

<template>
  <header class="flex h-12 shrink-0 items-center border-b border-sidebar-border bg-sidebar px-2.5">
    <NuxtLink
      to="/"
      class="flex items-center gap-2 rounded-md p-1 font-semibold"
    >
      <AppLogo class="size-6" />
      <span>Corral</span>
    </NuxtLink>
  </header>
</template>
