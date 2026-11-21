<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { libraryPageQuery } from '#layers/library/app/queries/library'

// One Library page, by its path
definePageMeta({ layout: 'library' })
const route = useRoute()
const path = computed(() => ([] as string[]).concat(route.params.path ?? []).join('/'))
const page = useQuery(computed(() => libraryPageQuery(path.value)))
useSeoMeta({ title: () => `${page.data.value?.title ?? 'Page'} · Library` })
</script>

<template>
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
    <AppLoadError
      v-if="page.error.value"
      :title="`No page at ${path}`"
      :description="page.error.value.message"
      :retry="page.refetch"
    />
    <UiSkeleton
      v-else-if="!page.data.value"
      class="h-64 w-full"
    />
    <LibraryPageView
      v-else
      :page="page.data.value"
    />
  </div>
</template>
