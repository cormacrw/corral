<script setup lang="ts">
import { richBlocksToText } from '@corral/core'
import { refDebounced } from '@vueuse/core'
import { useQuery } from '@tanstack/vue-query'
import { librarySearchQuery } from '#layers/library/app/queries/library'
import { libraryPagePath } from '#layers/library/app/utils/library-routes'

// Search the Library, or one project and the top level. Shows its results
// when there's a query; the page shows its own content otherwise.
const props = defineProps<{ project?: string, projectNames?: Record<string, string>, placeholder?: string }>()
const route = useRoute()
const router = useRouter()
const query = ref(typeof route.query.q === 'string' ? route.query.q : '')
watch(() => route.query.q, (q) => {
  const next = typeof q === 'string' ? q : ''
  // Compared trimmed: the URL holds the trimmed text, so a space being typed stays
  if (next !== query.value.trim()) query.value = next
})
const debounced = refDebounced(query, 250)
watch(debounced, (q) => {
  const trimmed = q.trim()
  const current = typeof route.query.q === 'string' ? route.query.q : ''
  if (trimmed !== current) void router.replace({ query: trimmed ? { q: trimmed } : {} })
})
const search = useQuery(computed(() => librarySearchQuery(debounced.value, props.project)))
const searching = computed(() => debounced.value.trim().length > 0)
defineExpose({ searching })
const where = (project: string | null) => project ? props.projectNames?.[project] ?? project : 'Top level'
</script>

<template>
  <div class="flex flex-col gap-3">
    <AppInput
      v-model="query"
      icon="i-hugeicons-search-01"
      :placeholder="placeholder ?? 'Search the Library'"
      class="w-full"
      data-testid="library-search"
    />
    <template v-if="searching">
      <AppLoadError
        v-if="search.error.value && !search.data.value"
        title="Could not search the Library"
        :description="search.error.value.message"
        :retry="() => search.refetch()"
      />
      <UiSkeleton
        v-else-if="search.isPending.value"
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
          :key="`${hit.project}:${hit.path}`"
        >
          <NuxtLink
            :to="libraryPagePath(hit.project, hit.path)"
            class="flex flex-col gap-0.5 p-3 hover:bg-muted/50"
          >
            <span class="font-medium">{{ hit.title }}</span>
            <span class="text-xs text-muted-foreground">{{ where(hit.project) }} · <span class="font-mono">{{ hit.path }}</span></span>
            <span class="text-sm text-muted-foreground">{{ richBlocksToText(hit.summary) }}</span>
          </NuxtLink>
        </li>
      </ul>
    </template>
  </div>
</template>
