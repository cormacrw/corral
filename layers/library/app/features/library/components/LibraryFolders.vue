<script setup lang="ts">
import { richBlocksToText } from '@corral/core'
import type { LibraryPageSummary } from '@corral/contracts'
import { folderLabel, pageFolders } from '#layers/library/app/features/library/utils/library'
import { libraryPagePath } from '#layers/library/app/utils/library-routes'

// Pages as cards, grouped by their folder
const props = defineProps<{ pages: LibraryPageSummary[], topLabel?: string }>()
const folders = computed(() => pageFolders(props.pages))
</script>

<template>
  <div class="flex flex-col gap-6">
    <section
      v-for="group in folders"
      :key="group.folder"
      class="flex flex-col gap-2"
    >
      <h2 class="text-sm font-semibold text-muted-foreground">
        {{ group.folder ? folderLabel(group.folder) : topLabel ?? folderLabel('') }}
      </h2>
      <ul class="grid gap-2 sm:grid-cols-2">
        <li
          v-for="page in group.pages"
          :key="page.path"
        >
          <NuxtLink
            :to="libraryPagePath(page.project, page.path)"
            class="flex h-full flex-col gap-1.5 rounded-lg border border-border p-3 hover:bg-muted/50"
            data-testid="library-page-card"
          >
            <span class="font-medium">{{ page.title }}</span>
            <span class="line-clamp-2 text-sm text-muted-foreground">{{ richBlocksToText(page.summary) }}</span>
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
</template>
