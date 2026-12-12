<script setup lang="ts">
import type { LibraryPageSummary } from '@corral/contracts'
import { useQuery } from '@tanstack/vue-query'
import { libraryPagesQuery, libraryProjectsQuery } from '#layers/library/app/queries/library'
import { LIBRARY_PATH } from '#layers/library/app/utils/library-routes'

// One project's documentation: search it (with the top level), or browse it by folder
definePageMeta({ layout: 'library' })
const route = useRoute()
const key = computed(() => String(route.params.project))
const projects = useQuery(libraryProjectsQuery())
const project = computed(() => projects.data.value?.find(p => p.key === key.value) ?? null)
const pages = useQuery(computed(() => ({
  ...libraryPagesQuery(),
  select: (all: LibraryPageSummary[]) => all.filter(p => p.project === key.value)
})))
const search = useTemplateRef<{ searching: boolean }>('search')
useSeoMeta({ title: () => `${project.value?.name ?? key.value} · Library` })
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <div class="flex flex-col gap-1">
      <NuxtLink
        :to="LIBRARY_PATH"
        class="text-xs text-muted-foreground hover:text-foreground"
      >Library</NuxtLink>
      <h1 class="text-xl font-semibold">
        {{ project?.name ?? key }}
      </h1>
      <p
        v-if="project"
        class="text-sm text-muted-foreground"
      >
        {{ project.pages }} page{{ project.pages === 1 ? '' : 's' }} from <span class="font-mono">{{ project.repository }}</span>, kept current by the librarian.
      </p>
    </div>
    <LibrarySearch
      ref="search"
      :project="key"
      :project-names="project ? { [project.key]: project.name } : {}"
      :placeholder="`Search ${project?.name ?? key} and the top level`"
    />
    <template v-if="!search?.searching">
      <AppLoadError
        v-if="pages.error.value && !pages.data.value"
        title="Could not load the project's pages"
        :description="pages.error.value.message"
        :retry="() => pages.refetch()"
      />
      <UiSkeleton
        v-else-if="!pages.data.value"
        class="h-40 w-full"
      />
      <p
        v-else-if="!pages.data.value.length"
        class="text-sm text-muted-foreground"
      >
        No pages yet: the librarian writes them after the next sync.
      </p>
      <LibraryFolders
        v-else
        :pages="pages.data.value"
        top-label="Start here"
      />
    </template>
  </div>
</template>
