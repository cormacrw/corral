<script lang="ts">
import type { LibraryDashboardWindow } from '@corral/contracts'
import { LIBRARY_DASHBOARD_WINDOWS } from '@corral/contracts/client'
import { useQuery } from '@tanstack/vue-query'
import { libraryDashboardQuery, libraryProjectsQuery } from '#layers/library/app/queries/library'
import { libraryPagePath, libraryProjectPath } from '#layers/library/app/utils/library-routes'

const COMPACT_FORMAT = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const WINDOW_TABS = LIBRARY_DASHBOARD_WINDOWS.map(value => ({ label: `${value}d`, value }))
const compact = (value: number) => COMPACT_FORMAT.format(value)
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
</script>

<script setup lang="ts">
// The Library dashboard (docs/library.md): how big the Library is, how much
// of it is fact, how agents read it and what they couldn't find
definePageMeta({ layout: 'library' })
useSeoMeta({ title: 'Dashboard · Library' })

const days = ref<LibraryDashboardWindow>(30)
const query = useQuery(computed(() => libraryDashboardQuery(days.value)))
const data = query.data
const projects = useQuery(libraryProjectsQuery())
const names = computed<Record<string, string>>(() => Object.fromEntries((projects.data.value ?? []).map(p => [p.key, p.name])))

const readsDelta = computed(() => data.value ? data.value.reads.window - data.value.reads.previous : undefined)
const emptyShare = computed(() => data.value?.reads.searches ? Math.round(data.value.reads.emptySearches / data.value.reads.searches * 100) : 0)
const spark = computed(() => data.value?.reads.byDay.map(d => d.inCorral + d.outside))
const unansweredSpark = computed(() => data.value?.reads.searchesByDay.map(d => d.unanswered))
const mostReadItems = computed(() => (data.value?.mostRead ?? []).map(page => ({
  key: `${page.project}:${page.path}`,
  label: page.title ?? page.path,
  sublabel: page.project ? names.value[page.project] ?? page.project : 'top level',
  value: page.reads,
  to: libraryPagePath(page.project, page.path)
})))
const projectWordItems = computed(() => (data.value?.projects ?? []).map(entry => ({
  key: entry.project ?? '-',
  label: entry.name,
  sublabel: `${entry.pages} page${entry.pages === 1 ? '' : 's'}`,
  value: entry.words,
  to: entry.project ? libraryProjectPath(entry.project) : undefined
})))
</script>

<template>
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 sm:p-6">
    <div class="flex flex-wrap items-end gap-3">
      <div class="min-w-48 flex-1">
        <h1 class="text-xl font-semibold">
          Dashboard
        </h1>
        <p class="text-sm text-muted-foreground">
          How big the Library is, how much of it is fact, and how agents read it.
        </p>
      </div>
      <AppTabs
        v-model="days"
        :items="WINDOW_TABS"
        :content="false"
        aria-label="Time window"
        data-testid="library-dashboard-window"
      />
    </div>

    <AppLoadError
      v-if="query.error.value && !data"
      title="Could not load the dashboard"
      :description="query.error.value.message"
      :retry="() => query.refetch()"
    />
    <UiSkeleton
      v-else-if="!data"
      class="h-96 w-full"
    />
    <template v-else>
      <div
        class="grid grid-cols-2 gap-3 lg:grid-cols-5"
        data-testid="library-stats"
      >
        <StatTile
          label="Pages"
          icon="i-hugeicons-book-open-01"
          :value="data.pages.toLocaleString()"
          :hint="`${data.sections.toLocaleString()} sections`"
        />
        <StatTile
          label="Size"
          icon="i-hugeicons-file-02"
          :value="`${compact(data.words)} words`"
          :hint="size(data.bytes)"
        />
        <StatTile
          label="Reads"
          icon="i-hugeicons-eye"
          :value="data.reads.window.toLocaleString()"
          :delta="readsDelta"
          :delta-label="readsDelta === undefined ? undefined : `${readsDelta >= 0 ? '+' : ''}${readsDelta.toLocaleString()}`"
          :hint="`in ${data.days}d · ${data.reads.total.toLocaleString()} all time`"
          :spark="spark"
          spark-color="var(--series-1)"
        />
        <StatTile
          label="Unanswered searches"
          icon="i-hugeicons-search-01"
          :value="data.reads.emptySearches.toLocaleString()"
          :hint="data.reads.searches ? `${emptyShare}% of ${data.reads.searches.toLocaleString()} searches` : 'No searches yet'"
          :spark="unansweredSpark"
          spark-color="var(--series-4)"
        />
        <StatTile
          label="Waiting for the librarian"
          icon="i-hugeicons-database-sync"
          :value="data.staged.pending.toLocaleString()"
          :hint="`${data.staged.absorbed.toLocaleString()} absorbed · ${data.librarianTurns} turns`"
        />
      </div>

      <AppCard>
        <template #header>
          <div class="flex flex-wrap items-baseline gap-x-3">
            <h2 class="font-medium">
              Fact and work in progress
            </h2>
            <p class="text-xs text-muted-foreground">
              Every section of every page, by status: established is what the code on the default branch does
            </p>
          </div>
        </template>
        <LibraryStatusBar :statuses="data.statuses" />
      </AppCard>

      <div class="grid gap-4 lg:grid-cols-3">
        <AppCard class="lg:col-span-2">
          <template #header>
            <h2 class="font-medium">
              Reads per day
            </h2>
          </template>
          <LibraryReadsChart :days="data.reads.byDay" />
        </AppCard>
        <AppCard>
          <template #header>
            <h2 class="font-medium">
              Pages over time
            </h2>
          </template>
          <LibraryGrowthChart :days="data.growth" />
        </AppCard>
      </div>

      <div class="grid gap-4 lg:grid-cols-3">
        <AppCard
          class="lg:col-span-2"
          data-testid="library-searches-by-day"
        >
          <template #header>
            <h2 class="font-medium">
              Unanswered searches per day
            </h2>
            <p class="text-xs text-muted-foreground">
              Searches that found nothing, against all searches
            </p>
          </template>
          <LibrarySearchesChart :days="data.reads.searchesByDay" />
        </AppCard>
        <AppCard data-testid="library-empty-searches">
          <template #header>
            <h2 class="font-medium">
              Unanswered searches
            </h2>
            <p class="text-xs text-muted-foreground">
              What agents looked for that the Library doesn't cover. The librarian sees these too.
            </p>
          </template>
          <p
            v-if="!data.searchesThatFoundNothing.length"
            class="text-sm text-muted-foreground"
          >
            Every search in the last {{ data.days }} days found something.
          </p>
          <table
            v-else
            class="w-full text-sm"
          >
            <thead class="text-left text-xs text-muted-foreground">
              <tr>
                <th class="pb-2 font-normal">
                  Search
                </th>
                <th class="pb-2 text-right font-normal">
                  Times
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              <tr
                v-for="search in data.searchesThatFoundNothing"
                :key="search.query"
              >
                <td class="py-1.5">
                  “{{ search.query }}”
                </td>
                <td class="py-1.5 text-right tabular-nums">
                  {{ search.times }}
                </td>
              </tr>
            </tbody>
          </table>
        </AppCard>
      </div>

      <div class="grid gap-4 lg:grid-cols-2">
        <AppCard>
          <template #header>
            <h2 class="font-medium">
              Most read
            </h2>
            <p class="text-xs text-muted-foreground">
              Pages agents opened, last {{ data.days }} days
            </p>
          </template>
          <LibraryBarList
            :items="mostReadItems"
            empty="No page has been opened yet."
          />
        </AppCard>
        <AppCard>
          <template #header>
            <h2 class="font-medium">
              Where the words are
            </h2>
            <p class="text-xs text-muted-foreground">
              Words by project, and across projects
            </p>
          </template>
          <LibraryBarList
            :items="projectWordItems"
            :format="compact"
            empty="No pages yet."
          />
        </AppCard>
      </div>
    </template>
  </div>
</template>
