<script setup lang="ts">
// The header across every module on the web, above the module rail: the
// product's name on the left, a centre the current module fills through
// <Teleport defer to="#platform-header-center"> (Factory puts its search
// there), and you on the right, opening your profile. The profile still
// lives in Factory, so its avatar comes from there for now.
// .corral/wiki/frontend-structure.md
</script>

<template>
  <header class="grid h-12 shrink-0 grid-cols-[1fr_minmax(0,32rem)_1fr] items-center gap-3 border-b border-sidebar-border bg-sidebar px-2.5">
    <NuxtLink
      to="/"
      class="flex items-center gap-2 justify-self-start rounded-md p-1 font-semibold"
    >
      <AppLogo class="size-6" />
      <span>Corral</span>
    </NuxtLink>
    <div
      id="platform-header-center"
      class="flex min-w-0 justify-center"
    />
    <NuxtLink
      to="/settings/profile"
      aria-label="Your profile"
      class="justify-self-end rounded-full"
    >
      <AgentAvatar
        name="You"
        size="sm"
      />
    </NuxtLink>
  </header>
</template>
