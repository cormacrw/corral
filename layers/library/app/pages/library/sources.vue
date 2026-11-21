<script setup lang="ts">
import { errorText } from '@corral/core'
import type { LibrarySource, LibraryStagedItem } from '@corral/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { timeAgo } from '#layers/ui/app/lib/time'
import { SOURCE_KIND } from '#layers/library/app/features/library/utils/library'
import { addLibrarySource, libraryItemsQuery, libraryStatusQuery, removeLibrarySource, stopLibrarian, syncLibrary } from '#layers/library/app/queries/library'

// Sources (docs/library.md): what the Library reads, what's staged, and the
// librarian's turns
definePageMeta({ layout: 'library' })
useSeoMeta({ title: 'Sources · Library' })

const client = useQueryClient()
const toast = useToast()
const status = useQuery(libraryStatusQuery())
const filter = ref<LibraryStagedItem['status'] | 'all'>('pending')
const items = useQuery(computed(() => libraryItemsQuery(filter.value === 'all' ? undefined : filter.value)))
const add = useMutation(addLibrarySource(client))
const remove = useMutation(removeLibrarySource(client))
const sync = useMutation(syncLibrary(client))
const stop = useMutation(stopLibrarian(client))
const repository = ref('')

const repositories = computed(() => {
  const byRepo = new Map<string, LibrarySource[]>()
  for (const source of status.data.value?.sources ?? []) byRepo.set(source.repository, [...byRepo.get(source.repository) ?? [], source])
  return [...byRepo].map(([name, sources]) => ({ name, sources }))
})
const running = computed(() => status.data.value?.turns.find(turn => turn.state === 'running') ?? null)

async function addSource() {
  const name = repository.value.trim()
  if (!name) return
  try {
    await add.mutateAsync(name)
    repository.value = ''
    toast.add({ title: `Added ${name}`, description: 'The librarian surveys it once it has synced.', color: 'success' })
  } catch (e) {
    toast.add({ title: 'Not added', description: errorText(e), color: 'error' })
  }
}

async function act(work: () => Promise<unknown>, failed: string) {
  try {
    await work()
  } catch (e) {
    toast.add({ title: failed, description: errorText(e), color: 'error' })
  }
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <AppLoadError
      v-if="status.error.value"
      title="Could not load the Library's sources"
      :description="status.error.value.message"
      :retry="status.refetch"
    />

    <AppCard data-testid="library-sources">
      <template #header>
        <div class="flex flex-wrap items-start gap-3">
          <div class="min-w-48 flex-1">
            <h2 class="font-medium">
              Sources
            </h2>
            <p class="text-xs text-muted-foreground">
              Each repository's pull requests and code, read through a runner's GitHub login. Synced every few minutes; the librarian then works through what's new.
            </p>
          </div>
          <AppButton
            :label="status.data.value?.syncing || sync.isPending.value ? 'Syncing…' : 'Sync now'"
            icon="i-hugeicons-refresh"
            variant="outline"
            :loading="status.data.value?.syncing || sync.isPending.value"
            data-testid="library-sync"
            @click="act(() => sync.mutateAsync(), 'Not synced')"
          />
        </div>
      </template>
      <div class="flex flex-col gap-4">
        <form
          class="flex flex-wrap gap-2"
          @submit.prevent="addSource"
        >
          <AppInput
            v-model="repository"
            placeholder="owner/repository on GitHub"
            class="min-w-60 flex-1"
            data-testid="library-repository"
          />
          <AppButton
            type="submit"
            label="Add source"
            icon="i-hugeicons-add-01"
            :disabled="!repository.trim()"
            :loading="add.isPending.value"
            data-testid="library-add-source"
          />
        </form>
        <UiSkeleton
          v-if="!status.data.value"
          class="h-24 w-full"
        />
        <p
          v-else-if="!repositories.length"
          class="text-sm text-muted-foreground"
        >
          No sources yet.
        </p>
        <div
          v-for="repo in repositories"
          :key="repo.name"
          class="rounded-lg border border-border"
          data-testid="library-repository-row"
        >
          <div class="border-b border-border px-3 py-2 font-medium">
            {{ repo.name }}
          </div>
          <ul class="divide-y divide-border">
            <li
              v-for="source in repo.sources"
              :key="source.id"
              class="flex flex-wrap items-center gap-3 px-3 py-2"
            >
              <Icon
                :name="SOURCE_KIND[source.kind]?.icon ?? 'i-hugeicons-file-02'"
                class="size-4 shrink-0 text-muted-foreground"
              />
              <div class="flex min-w-0 flex-1 flex-col">
                <span class="text-sm">{{ SOURCE_KIND[source.kind]?.label ?? source.kind }} <span class="text-muted-foreground">· {{ source.branch }}</span></span>
                <span class="text-xs text-muted-foreground">
                  {{ source.lastSyncedAt ? `Synced ${timeAgo(source.lastSyncedAt)}` : 'Not synced yet' }}
                  · {{ source.items.pending }} waiting · {{ source.items.absorbed }} absorbed · {{ source.items.discarded }} discarded
                </span>
                <span
                  v-if="source.lastError"
                  class="text-xs text-destructive"
                >{{ source.lastError }}</span>
              </div>
              <AppButton
                label="Remove"
                variant="ghost"
                color="error"
                size="sm"
                @click="act(() => remove.mutateAsync(source.id), 'Not removed')"
              />
            </li>
          </ul>
        </div>
      </div>
    </AppCard>

    <AppCard data-testid="library-turns">
      <template #header>
        <div class="flex flex-wrap items-start gap-3">
          <div class="min-w-48 flex-1">
            <h2 class="font-medium">
              The librarian
            </h2>
            <p class="text-xs text-muted-foreground">
              An agent on your runners that turns what's staged into pages, one turn at a time.
            </p>
          </div>
          <AppButton
            v-if="running"
            label="Stop"
            icon="i-hugeicons-stop"
            variant="outline"
            color="error"
            :loading="stop.isPending.value"
            @click="act(() => stop.mutateAsync(), 'Not stopped')"
          />
        </div>
      </template>
      <p
        v-if="!status.data.value?.turns.length"
        class="text-sm text-muted-foreground"
      >
        No turns yet.
      </p>
      <ul
        v-else
        class="flex flex-col gap-3"
      >
        <li
          v-for="turn in status.data.value.turns"
          :key="turn.id"
          class="flex flex-col gap-1"
          data-testid="library-turn"
        >
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <AppBadge
              :label="turn.state === 'running' ? 'Working' : turn.error ? 'Stopped' : 'Done'"
              :color="turn.state === 'running' ? 'info' : turn.error ? 'warning' : 'success'"
              variant="soft"
              size="sm"
            />
            <span>{{ turn.itemCount }} item{{ turn.itemCount === 1 ? '' : 's' }} from {{ turn.repository }}</span>
            <span class="text-xs text-muted-foreground">started {{ timeAgo(turn.startedAt) }}</span>
          </div>
          <p
            v-if="turn.error"
            class="text-xs text-muted-foreground"
          >
            {{ turn.error }}
          </p>
          <MarkdownText
            v-if="turn.summary"
            :text="turn.summary"
            class="text-sm text-muted-foreground"
          />
        </li>
      </ul>
    </AppCard>

    <AppCard data-testid="library-items">
      <template #header>
        <div class="flex flex-wrap items-center gap-3">
          <h2 class="flex-1 font-medium">
            Staged
          </h2>
          <AppTabs
            v-model="filter"
            :items="[{ label: 'Waiting', value: 'pending' }, { label: 'Absorbed', value: 'absorbed' }, { label: 'Discarded', value: 'discarded' }, { label: 'All', value: 'all' }]"
            :content="false"
            aria-label="Which items"
          />
        </div>
      </template>
      <p
        v-if="items.data.value && !items.data.value.length"
        class="text-sm text-muted-foreground"
      >
        Nothing here.
      </p>
      <ul
        v-else
        class="divide-y divide-border"
      >
        <li
          v-for="item in items.data.value"
          :key="item.id"
          class="flex flex-wrap items-center gap-2 py-2 text-sm"
        >
          <Icon
            :name="item.kind === 'pull_request' ? 'i-hugeicons-git-pull-request' : 'i-hugeicons-source-code'"
            class="size-4 shrink-0 text-muted-foreground"
          />
          <a
            :href="item.url ?? undefined"
            target="_blank"
            rel="noopener"
            class="min-w-0 flex-1 truncate hover:underline"
          >{{ item.title }}</a>
          <span
            v-if="item.state"
            class="text-xs text-muted-foreground"
          >{{ item.state }}</span>
          <span
            v-if="item.note"
            class="w-full pl-6 text-xs text-muted-foreground"
          >{{ item.note }}</span>
        </li>
      </ul>
    </AppCard>
  </div>
</template>
