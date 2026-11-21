<script setup lang="ts">
// A top-level Library page, across projects
definePageMeta({ layout: 'library' })
const route = useRoute()
const path = computed(() => ([] as string[]).concat(route.params.path ?? []).join('/'))
</script>

<template>
  <LibraryPageRoute
    :project="null"
    :path="path"
  />
</template>
