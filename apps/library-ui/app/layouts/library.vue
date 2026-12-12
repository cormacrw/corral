<template>
  <AppModuleLayout
    title="Library"
    icon="i-hugeicons-library"
    bar-test-id="library-bar"
  >
    <template #sidebar>
      <LibrarySidebar />
    </template>
    <slot />
  </AppModuleLayout>
</template>
