<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { libraryPagesQuery, libraryProjectsQuery } from '#layers/library/app/queries/library'
import { LIBRARY_PATH, libraryProjectPath } from '#layers/library/app/utils/library-routes'

// The Library: its projects, each with its own documentation, and the few
// top-level pages across them (docs/library.md)
definePageMeta({ layout: 'library' })
useSeoMeta({ title: 'Library' })

const projects = useQuery(libraryProjectsQuery())
// Share the sidebar's all-pages query instead of polling a second /pages?project= query
const topLevel = useQuery({ ...libraryPagesQuery(), select: pages => pages.filter(p => p.project === null) })
const names = computed(() => Object.fromEntries((projects.data.value ?? []).map(p => [p.key, p.name])))
const search = useTemplateRef<{ searching: boolean }>('search')
const error = computed(() => projects.error.value ?? topLevel.error.value)
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <div class="flex flex-col gap-1">
      <h1 class="text-xl font-semibold">
        Library
      </h1>
      <p class="text-sm text-muted-foreground">
        Living documentation of your projects, kept current by the librarian from the code and pull requests. Every agent reads it.
      </p>
    </div>
    <LibrarySearch
      ref="search"
      :project-names="names"
    />

    <template v-if="!search?.searching">
      <AppLoadError
        v-if="error && (!projects.data.value || !topLevel.data.value)"
        title="Could not load the Library"
        :description="error.message"
        :retry="() => { projects.refetch(); topLevel.refetch() }"
      />
      <UiSkeleton
        v-else-if="!projects.data.value || !topLevel.data.value"
        class="h-40 w-full"
      />
      <div
        v-else-if="!projects.data.value.length && !topLevel.data.value.length"
        class="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border p-6"
        data-testid="library-empty"
      >
        <p class="text-sm text-muted-foreground">
          The Library is empty. Add a repository in Sources: it becomes a project, which the librarian surveys and then keeps up with.
        </p>
        <AppButton
          label="Add a source"
          icon="i-hugeicons-database-sync"
          :to="`${LIBRARY_PATH}/sources`"
        />
      </div>
      <template v-else>
        <section class="flex flex-col gap-2">
          <h2 class="text-sm font-semibold text-muted-foreground">
            Projects
          </h2>
          <ul class="grid gap-2 sm:grid-cols-2">
            <li
              v-for="project in projects.data.value"
              :key="project.key"
            >
              <NuxtLink
                :to="libraryProjectPath(project.key)"
                class="flex h-full flex-col gap-1.5 rounded-lg border border-border p-4 hover:bg-muted/50"
                data-testid="library-project-card"
              >
                <span class="flex items-center gap-2 font-medium">
                  <Icon
                    name="i-hugeicons-folder-library"
                    class="size-4 text-muted-foreground"
                  />
                  {{ project.name }}
                </span>
                <span class="text-sm text-muted-foreground">{{ project.pages }} page{{ project.pages === 1 ? '' : 's' }} · <span class="font-mono text-xs">{{ project.repository }}</span></span>
                <span class="mt-auto flex flex-wrap gap-1 pt-1">
                  <LibrarySectionStatus
                    v-for="(count, status) in project.statuses"
                    :key="status"
                    :status="status"
                    :count="count"
                  />
                </span>
              </NuxtLink>
            </li>
          </ul>
        </section>
        <section
          v-if="topLevel.data.value.length"
          class="flex flex-col gap-2"
        >
          <div>
            <h2 class="text-sm font-semibold text-muted-foreground">
              Across projects
            </h2>
            <p class="text-xs text-muted-foreground">
              What spans projects: how they relate, shared conventions and terms
            </p>
          </div>
          <LibraryFolders
            :pages="topLevel.data.value"
            top-label="Top level"
          />
        </section>
      </template>
    </template>
  </div>
</template>
