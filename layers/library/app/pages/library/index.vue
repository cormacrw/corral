<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { folderLabel, pageFolders } from '#layers/library/app/features/library/utils/library'
import { libraryPagesQuery, librarySearchQuery } from '#layers/library/app/queries/library'
import { libraryPagePath, LIBRARY_PATH } from '#layers/library/app/utils/library-routes'
import { refDebounced } from '@vueuse/core'

// Pages: search the Library, or browse it by folder (docs/library.md)
definePageMeta({ layout: 'library' })
useSeoMeta({ title: 'Library' })

const route = useRoute()
const router = useRouter()
const query = ref(typeof route.query.q === 'string' ? route.query.q : '')
const debounced = refDebounced(query, 250)
watch(debounced, q => void router.replace({ query: q ? { q } : {} }))
const pages = useQuery(libraryPagesQuery())
const search = useQuery(computed(() => librarySearchQuery(debounced.value)))
const folders = computed(() => pageFolders(pages.data.value ?? []))
const searching = computed(() => debounced.value.trim().length > 0)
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
    <AppInput
      v-model="query"
      icon="i-hugeicons-search-01"
      placeholder="Search the Library"
      class="w-full"
      data-testid="library-search"
    />

    <AppLoadError
      v-if="pages.error.value"
      title="Could not load the Library"
      :description="pages.error.value.message"
      :retry="pages.refetch"
    />
    <template v-else-if="searching">
      <UiSkeleton
        v-if="search.isPending.value"
        class="h-24 w-full"
      />
      <p
        v-else-if="!search.data.value?.length"
        class="text-sm text-muted-foreground"
      >
        Nothing in the Library matches “{{ debounced }}”.
      </p>
      <ul
        v-else
        class="divide-y divide-border rounded-lg border border-border"
        data-testid="library-results"
      >
        <li
          v-for="hit in search.data.value"
          :key="hit.path"
        >
          <NuxtLink
            :to="libraryPagePath(hit.path)"
            class="flex flex-col gap-0.5 p-3 hover:bg-muted/50"
          >
            <span class="font-medium">{{ hit.title }}</span>
            <span class="font-mono text-xs text-muted-foreground">{{ hit.path }}</span>
            <span class="text-sm text-muted-foreground">{{ hit.summary }}</span>
          </NuxtLink>
        </li>
      </ul>
    </template>
    <UiSkeleton
      v-else-if="!pages.data.value"
      class="h-40 w-full"
    />
    <div
      v-else-if="!pages.data.value.length"
      class="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border p-6"
      data-testid="library-empty"
    >
      <p class="text-sm text-muted-foreground">
        The Library is empty. Add a repository in Sources: the librarian surveys its code, then keeps up with its pull requests.
      </p>
      <AppButton
        label="Add a source"
        icon="i-hugeicons-database-sync"
        :to="`${LIBRARY_PATH}/sources`"
      />
    </div>
    <div
      v-else
      class="flex flex-col gap-6"
    >
      <section
        v-for="group in folders"
        :key="group.folder"
        class="flex flex-col gap-2"
      >
        <h2 class="text-sm font-semibold text-muted-foreground">
          {{ folderLabel(group.folder) }}
        </h2>
        <ul class="grid gap-2 sm:grid-cols-2">
          <li
            v-for="page in group.pages"
            :key="page.path"
          >
            <NuxtLink
              :to="libraryPagePath(page.path)"
              class="flex h-full flex-col gap-1.5 rounded-lg border border-border p-3 hover:bg-muted/50"
              data-testid="library-page-card"
            >
              <span class="font-medium">{{ page.title }}</span>
              <span class="line-clamp-2 text-sm text-muted-foreground">{{ page.summary }}</span>
              <span class="mt-auto flex flex-wrap gap-1 pt-1">
                <LibrarySectionStatus
                  v-for="(count, status) in page.statuses"
                  :key="status"
                  :status="status"
                  :count="count"
                />
              </span>
            </NuxtLink>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
