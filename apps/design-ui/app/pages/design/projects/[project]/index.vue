<script setup lang="ts">
import { useMutation, useQuery } from '@tanstack/vue-query'
import { designCatalogQuery, rebuildCatalog } from '#layers/design/app/queries/design'
import { DESIGN_PATH, designComponentPath } from '#layers/design/app/utils/design-routes'
import { usePlanRunner } from '#layers/reins/app/features/plan/composables/usePlanRunner'
import { catalogState, timeAgo } from '#layers/design/app/features/design-module/utils/design'

// A project's component catalog (D41): its components grouped and searchable,
// or why there is none yet
definePageMeta({ layout: 'design' })

const route = useRoute()
const key = computed(() => String(route.params.project))
const catalog = useQuery(computed(() => designCatalogQuery(key.value)))
const project = computed(() => catalog.data.value?.project ?? null)
useSeoMeta({ title: () => project.value ? `${project.value.name} · Design` : 'Design' })
const state = computed(() => project.value ? catalogState(project.value) : null)
const rebuild = useMutation(rebuildCatalog)
const { pm } = usePlanRunner()

const search = ref('')
const groups = computed(() => {
  const words = search.value.trim().toLowerCase()
  const byGroup = new Map<string, NonNullable<typeof catalog.data.value>['components']>()
  for (const c of catalog.data.value?.components ?? []) {
    if (words && !`${c.title} ${c.group} ${c.source}`.toLowerCase().includes(words)) continue
    if (!byGroup.has(c.group)) byGroup.set(c.group, [])
    byGroup.get(c.group)!.push(c)
  }
  return [...byGroup.entries()].map(([name, components]) => ({ name, components }))
})
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
    <AppBreadcrumb :items="[{ label: 'Design', to: DESIGN_PATH }, { label: project?.name ?? key }]" />
    <AppLoadError
      v-if="catalog.error.value && !catalog.data.value"
      title="Could not load the catalog"
      :description="catalog.error.value.message"
      :retry="() => catalog.refetch()"
    />
    <UiSkeleton
      v-else-if="!project"
      class="h-40 w-full"
    />
    <template v-else>
      <div class="flex flex-wrap items-start gap-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <h1 class="text-xl font-semibold">
            {{ project.name }} components
          </h1>
          <p
            v-if="project.catalog"
            class="text-sm text-muted-foreground"
            data-testid="design-catalog-source"
          >
            Built {{ timeAgo(project.catalog.finishedAt) }} from <span class="font-mono text-xs">{{ project.defaultBranch }} @ {{ project.catalog.commit }}</span> · {{ project.catalog.commitTitle }}
          </p>
          <p
            v-else
            class="font-mono text-xs text-muted-foreground"
          >
            {{ project.repository }}
          </p>
        </div>
        <AppButton
          v-if="project.setup === 'declared'"
          label="Rebuild"
          icon="i-hugeicons-refresh"
          color="neutral"
          variant="outline"
          :loading="rebuild.isPending.value"
          :disabled="Boolean(project.build && project.build.status !== 'failed')"
          data-testid="design-rebuild"
          @click="rebuild.mutate(key)"
        />
      </div>

      <!-- Not set up: nothing is guessed, so say what to declare -->
      <div
        v-if="state === 'not_set_up'"
        class="flex flex-col gap-4 rounded-lg border border-dashed border-border p-6"
        data-testid="design-not-set-up"
      >
        <div class="flex flex-col gap-1">
          <h2 class="font-medium">
            This project hasn't declared a component catalog
          </h2>
          <p class="text-sm text-muted-foreground">
            Corral builds a catalog only from what the project's docs declare. Add these three things to <span class="font-mono text-xs">.corral/agents/designer.md</span>, <span class="font-mono text-xs">CLAUDE.md</span> or <span class="font-mono text-xs">CORRAL.md</span> on {{ project.defaultBranch }}:
          </p>
        </div>
        <ol class="flex flex-col gap-2 text-sm">
          <li
            v-for="(item, index) in [
              { title: 'Where the story files are', detail: 'A glob, for example src/components/**/*.stories.ts' },
              { title: 'The command that builds the catalog', detail: 'For example pnpm catalog' },
              { title: 'The folder it writes', detail: 'A static bundle with index.html and catalog.json at its root' }
            ]"
            :key="item.title"
            class="flex gap-3"
          >
            <span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">{{ index + 1 }}</span>
            <span><span class="font-medium">{{ item.title }}</span><br><span class="text-muted-foreground">{{ item.detail }}</span></span>
          </li>
        </ol>
        <p class="text-sm text-muted-foreground">
          A designer can propose the declaration for you. It reaches {{ project.defaultBranch }} through a Factory task, like any other change.
        </p>
        <div>
          <AppButton
            :label="`Ask ${pm?.name ?? 'the PM'} to set it up`"
            icon="i-hugeicons-bubble-chat"
            to="/chat"
          />
        </div>
      </div>

      <template v-else>
        <DesignCatalogBuild
          :project="project"
          :rebuilding="rebuild.isPending.value"
          @rebuild="rebuild.mutate(key)"
        />

        <!-- The first build is still running, or failed: no catalog to show -->
        <div
          v-if="state === 'first_build'"
          class="grid grid-cols-1 gap-2 sm:grid-cols-2"
          aria-hidden="true"
          data-testid="design-first-build"
        >
          <UiSkeleton
            v-for="n in 4"
            :key="n"
            class="h-20 w-full"
          />
        </div>
        <div
          v-else-if="state === 'empty'"
          class="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border p-6"
          data-testid="design-catalog-empty"
        >
          <h2 class="font-medium">
            The catalog is empty
          </h2>
          <p class="text-sm text-muted-foreground">
            The build found no story files matching <span class="font-mono text-xs">{{ project.declaration?.stories }}</span>. Start a session to add a component's first stories; they show here once the work merges into {{ project.defaultBranch }}.
          </p>
          <DesignNewSession
            :project="project.key"
            :component="null"
            label="Start a session"
          />
        </div>
        <template v-else-if="state === 'ready'">
          <AppInput
            v-model="search"
            icon="i-hugeicons-search-01"
            placeholder="Search components…"
            size="lg"
            aria-label="Search components"
            data-testid="design-catalog-search"
          />
          <p
            v-if="!groups.length"
            class="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"
            data-testid="design-catalog-no-results"
          >
            No component matches “{{ search }}”.
          </p>
          <section
            v-for="group in groups"
            :key="group.name"
            class="flex flex-col gap-2"
            data-testid="design-catalog-group"
          >
            <h2 class="text-sm font-semibold text-muted-foreground">
              {{ group.name }} <span class="font-normal tabular-nums">{{ group.components.length }}</span>
            </h2>
            <ul class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <li
                v-for="component in group.components"
                :key="component.id"
              >
                <NuxtLink
                  :to="designComponentPath(project.key, component.id)"
                  class="flex h-full min-w-0 flex-col gap-1 rounded-lg border border-border p-3 hover:bg-muted/50"
                  data-testid="design-component-card"
                >
                  <span class="flex items-center gap-2">
                    <Icon
                      name="i-hugeicons-puzzle"
                      class="size-4 shrink-0 text-muted-foreground"
                    />
                    <span class="min-w-0 flex-1 truncate font-medium">{{ component.title }}</span>
                    <AppBadge
                      v-if="component.openSessions"
                      :label="`${component.openSessions} open session${component.openSessions === 1 ? '' : 's'}`"
                      color="info"
                      variant="subtle"
                      size="sm"
                    />
                  </span>
                  <span class="truncate text-sm text-muted-foreground">{{ component.stories }} {{ component.stories === 1 ? 'story' : 'stories' }} · changed {{ timeAgo(component.origin.mergedAt) }}<template v-if="component.origin.taskRef"> by {{ component.origin.taskRef }}</template></span>
                  <span class="truncate font-mono text-xs text-muted-foreground">{{ component.source }}</span>
                </NuxtLink>
              </li>
            </ul>
          </section>
        </template>
      </template>
    </template>
  </div>
</template>
