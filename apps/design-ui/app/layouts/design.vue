<template>
  <AppModuleLayout
    title="Design"
    icon="i-hugeicons-paint-board"
    bar-test-id="design-bar"
  >
    <template #sidebar>
      <DesignSidebar />
    </template>
    <slot />
  </AppModuleLayout>
</template>
