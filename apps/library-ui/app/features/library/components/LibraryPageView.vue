<script setup lang="ts">
import type { LibraryPage } from '@corral/contracts'
import { richBlocksToText } from '@corral/core'
import { LIBRARY_PATH, libraryProjectPath } from '#layers/library/app/utils/library-routes'

// One Library page (D38): its sections, each with its status and the pull
// requests and commits it came from, and its history
const props = defineProps<{ page: LibraryPage, projectName?: string | null }>()
const crumbs = computed(() => props.page.path.split('/').slice(0, -1))
const summary = computed(() => richBlocksToText(props.page.summary))
const showHistory = ref(false)
watch(() => `${props.page.project ?? ''}:${props.page.path}`, () => {
  showHistory.value = false
})
</script>

<template>
  <article
    class="flex flex-col gap-6"
    data-testid="library-page"
  >
    <header class="flex flex-col gap-2">
      <nav
        aria-label="Path"
        class="flex flex-wrap items-center gap-1 font-mono text-xs text-muted-foreground"
      >
        <NuxtLink
          :to="LIBRARY_PATH"
          class="hover:text-foreground"
        >library</NuxtLink>
        <span aria-hidden="true">/</span>
        <NuxtLink
          v-if="page.project"
          :to="libraryProjectPath(page.project)"
          class="hover:text-foreground"
        >{{ projectName ?? page.project }}</NuxtLink>
        <span v-else>top level</span>
        <template
          v-for="(crumb, i) in crumbs"
          :key="i"
        >
          <span aria-hidden="true">/</span>
          <span>{{ crumb }}</span>
        </template>
      </nav>
      <h1 class="text-2xl font-semibold tracking-tight">
        {{ page.title }}
      </h1>
      <p class="text-muted-foreground">
        {{ summary }}
      </p>
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Revision {{ page.revision }} · updated <TimeAgo :at="page.updatedAt" /></span>
        <LibrarySectionStatus
          v-for="(count, status) in page.statuses"
          :key="status"
          :status="status"
          :count="count"
        />
      </div>
    </header>

    <section
      v-for="(section, index) in page.sections"
      :key="index"
      class="flex flex-col gap-2 border-t border-border pt-5"
      :class="section.status === 'superseded' && 'opacity-70'"
      data-testid="library-section"
    >
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-lg font-semibold">
          {{ section.heading }}
        </h2>
        <LibrarySectionStatus :status="section.status" />
      </div>
      <MarkdownText
        :text="section.body"
        class="text-sm"
      />
      <div
        v-if="section.sources.some(id => page.items[id])"
        class="flex flex-wrap items-center gap-1.5 pt-1"
      >
        <span class="text-xs text-muted-foreground">From</span>
        <template
          v-for="id in section.sources"
          :key="id"
        >
          <a
            v-if="page.items[id]"
            :href="page.items[id].url ?? undefined"
            target="_blank"
            rel="noopener"
            class="inline-flex max-w-full items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
            data-testid="library-section-source"
          >
            <Icon
              :name="page.items[id].kind === 'pull_request' ? 'i-hugeicons-git-pull-request' : 'i-hugeicons-source-code'"
              class="size-3.5 shrink-0"
            />
            <span class="truncate">{{ page.items[id].title }}</span>
            <span
              v-if="page.items[id].state"
              class="shrink-0"
            >· {{ page.items[id].state }}</span>
          </a>
        </template>
      </div>
    </section>

    <footer class="border-t border-border pt-4">
      <AppButton
        :label="showHistory ? 'Hide history' : `History (${page.revisions.length})`"
        icon="i-hugeicons-clock-01"
        variant="ghost"
        color="neutral"
        size="sm"
        @click="showHistory = !showHistory"
      />
      <ol
        v-if="showHistory"
        class="mt-2 flex flex-col gap-1.5 text-sm"
        data-testid="library-history"
      >
        <li
          v-for="revision in page.revisions"
          :key="revision.revision"
          class="flex flex-wrap gap-x-2 text-muted-foreground"
        >
          <span class="font-mono text-xs text-foreground">r{{ revision.revision }}</span>
          <span>{{ revision.change }} <TimeAgo :at="revision.createdAt" />:</span>
          <span class="text-foreground">{{ revision.reason }}</span>
        </li>
      </ol>
    </footer>
  </article>
</template>
