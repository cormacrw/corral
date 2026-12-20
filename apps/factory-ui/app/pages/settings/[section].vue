<script setup lang="ts">
definePageMeta({
  middleware: to => to.params.section === 'runner' ? navigateTo('/stable', { replace: true }) : undefined
})
</script>

<!-- Unknown sections retain the Settings shell with empty content. -->
<template>
  <div />
</template>
