<template>
  <AppModuleLayout
    title="Stable"
    icon="i-hugeicons-barns"
    bar-test-id="stable-bar"
  >
    <template #sidebar>
      <StableSidebar />
    </template>
    <slot />
  </AppModuleLayout>
</template>
