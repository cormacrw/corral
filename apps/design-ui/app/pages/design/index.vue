<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { timeAgo } from '#layers/ui/app/lib/time'
import { designProjectsQuery, designSessionsQuery } from '#layers/design/app/queries/design'
import { isOpenSession } from '#layers/design/app/features/design-module/utils/session'
import { designProjectPath } from '#layers/design/app/utils/design-routes'
import { plural, projectStatus } from '#layers/design/app/features/design-module/utils/design'

// Design (D41): every project's component catalog, each with its state
definePageMeta({ layout: 'design' })
useSeoMeta({ title: 'Design' })

const projects = useQuery(designProjectsQuery())
const sessions = useQuery(designSessionsQuery())
const open = computed(() => (sessions.data.value ?? []).filter(isOpenSession))
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <div class="flex flex-col gap-1">
      <h1 class="text-xl font-semibold">
        Design
      </h1>
      <p class="text-sm text-muted-foreground">
        Each project's components, built from its own story files. Open one to see its stories, props and where it last changed.
      </p>
    </div>
    <AppLoadError
      v-if="projects.error.value && !projects.data.value"
      title="Could not load Design"
      :description="projects.error.value.message"
      :retry="() => projects.refetch()"
    />
    <UiSkeleton
      v-else-if="!projects.data.value"
      class="h-40 w-full"
    />
    <p
      v-else-if="!projects.data.value.length"
      class="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"
    >
      No projects yet. Add one in Factory and its catalog shows here.
    </p>
    <section
      v-else
      class="flex flex-col gap-2"
    >
      <h2 class="text-sm font-semibold text-muted-foreground">
        Catalogs
      </h2>
      <ul class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <li
          v-for="project in projects.data.value"
          :key="project.key"
          class="min-w-0"
        >
          <NuxtLink
            :to="designProjectPath(project.key)"
            class="flex h-full min-w-0 flex-col gap-1.5 rounded-lg border border-border p-4 hover:bg-muted/50"
            data-testid="design-project-card"
          >
            <span class="flex min-w-0 items-center gap-2 font-medium">
              <Icon
                name="i-hugeicons-folder-01"
                class="size-4 shrink-0 text-muted-foreground"
              />
              <span class="min-w-0 flex-1 truncate">{{ project.name }}</span>
              <DesignStatusBadge :status="projectStatus(project)" />
            </span>
            <span
              v-if="project.setup === 'not_set_up'"
              class="text-sm text-muted-foreground"
            >No catalog build declared</span>
            <span
              v-else-if="!project.catalog"
              class="text-sm text-muted-foreground"
            >First catalog not built yet</span>
            <span
              v-else
              class="truncate text-sm text-muted-foreground"
            >{{ plural(project.components, 'component') }} · built {{ timeAgo(project.catalog.finishedAt) }} from <span class="font-mono text-xs">{{ project.catalog.commit.slice(0, 7) }}</span></span>
            <span class="truncate font-mono text-xs text-muted-foreground">{{ project.repository }}</span>
          </NuxtLink>
        </li>
      </ul>
    </section>
    <section
      v-if="open.length"
      class="flex flex-col gap-2"
      data-testid="design-open-sessions"
    >
      <h2 class="text-sm font-semibold text-muted-foreground">
        Open sessions
      </h2>
      <ul class="flex flex-col gap-2">
        <li
          v-for="session in open"
          :key="session.id"
        >
          <DesignSessionRow :session="session" />
        </li>
      </ul>
    </section>
  </div>
</template>
