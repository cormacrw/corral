<script setup lang="ts">
// A project's Library page
definePageMeta({ layout: 'library' })
const route = useRoute()
const project = computed(() => String(route.params.project))
const path = computed(() => ([] as string[]).concat(route.params.path ?? []).join('/'))
</script>

<template>
  <LibraryPageRoute
    :project="project"
    :path="path"
  />
</template>
