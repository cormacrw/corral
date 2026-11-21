<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { timeAgo } from '#layers/ui/app/lib/time'
import { libraryReadsQuery } from '#layers/library/app/queries/library'
import { libraryPagePath } from '#layers/library/app/utils/library-routes'

// Reads (docs/library.md): who read the Library and what they found, as the
// librarian sees it
definePageMeta({ layout: 'library' })
useSeoMeta({ title: 'Reads · Library' })
const reads = useQuery(libraryReadsQuery())
const TOOL: Record<string, string> = { library_search: 'Searched', library_read: 'Read', library_list: 'Listed', library_feedback: 'Feedback' }
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 sm:p-6">
    <div class="flex flex-col gap-1">
      <h1 class="text-xl font-semibold">
        Reads
      </h1>
      <p class="text-sm text-muted-foreground">
        Every read of the Library by an agent, in Corral or outside it. The librarian uses this to see what readers look for and can't find.
      </p>
    </div>
    <AppLoadError
      v-if="reads.error.value"
      title="Could not load reads"
      :description="reads.error.value.message"
      :retry="reads.refetch"
    />
    <UiSkeleton
      v-else-if="!reads.data.value"
      class="h-40 w-full"
    />
    <p
      v-else-if="!reads.data.value.length"
      class="text-sm text-muted-foreground"
    >
      No reads yet.
    </p>
    <ul
      v-else
      class="divide-y divide-border rounded-lg border border-border"
      data-testid="library-reads"
    >
      <li
        v-for="read in reads.data.value"
        :key="read.id"
        class="flex flex-col gap-1 p-3 text-sm"
      >
        <div class="flex flex-wrap items-baseline gap-x-2">
          <span class="font-medium">{{ read.reader }}</span>
          <span class="text-muted-foreground">{{ TOOL[read.tool] ?? read.tool }}</span>
          <span v-if="read.query">“{{ read.query }}”</span>
          <NuxtLink
            v-if="read.path"
            :to="libraryPagePath(read.path)"
            class="font-mono text-xs hover:underline"
          >{{ read.path }}</NuxtLink>
          <span class="ml-auto text-xs text-muted-foreground">{{ timeAgo(read.createdAt) }}</span>
        </div>
        <div
          v-if="read.tool === 'library_search'"
          class="text-xs"
          :class="read.results.some(r => r.rank > 0) ? 'text-muted-foreground' : 'text-warning'"
        >
          {{ !read.results.length ? 'Found nothing' : read.results.some(r => r.rank > 0) ? `Found ${read.results.map(r => r.path).join(', ')}` : `Only loose matches: ${read.results.map(r => r.path).join(', ')}` }}
        </div>
        <div
          v-if="read.note"
          class="text-xs text-muted-foreground"
        >
          {{ read.helpful ? 'Helped' : 'Didn\'t help' }}: {{ read.note }}
        </div>
      </li>
    </ul>
  </div>
</template>
