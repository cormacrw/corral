<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { libraryPageQuery, libraryProjectsQuery } from '#layers/library/app/queries/library'

// A page, in a project or at the top level (project null), by its path
const props = defineProps<{ project: string | null, path: string }>()
const page = useQuery(computed(() => libraryPageQuery(props.project, props.path)))
const projects = useQuery(libraryProjectsQuery())
const projectName = computed(() => props.project ? projects.data.value?.find(p => p.key === props.project)?.name ?? props.project : null)
useSeoMeta({ title: () => `${page.data.value?.title ?? 'Page'} · Library` })
</script>

<template>
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
    <AppLoadError
      v-if="page.error.value"
      :title="`No page at ${project ? `${project}/` : ''}${path}`"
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
      :project-name="projectName"
    />
  </div>
</template>
