<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { designProjectsQuery, designSessionsQuery } from '#layers/design/app/queries/design'
import { designProjectPath } from '#layers/design/app/utils/design-routes'
import { projectStatus, timeAgo } from '#layers/design/app/features/design-module/utils/design'

// Design (D41): every project's component catalog, and the sessions still open
definePageMeta({ layout: 'design' })
useSeoMeta({ title: 'Design' })

const projects = useQuery(designProjectsQuery())
const sessions = useQuery(designSessionsQuery())
const open = computed(() => (sessions.data.value ?? []).filter(s => !s.latestVersion || s.changedSinceVersion))
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <div class="flex flex-col gap-1">
      <h1 class="text-xl font-semibold">
        Design
      </h1>
      <p class="text-sm text-muted-foreground">
        Each project's components, built from its own story files. Open one to shape it with a designer, then send the result to Factory to build.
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
    <template v-else>
      <section class="flex flex-col gap-2">
        <h2 class="text-sm font-semibold text-muted-foreground">
          Catalogs
        </h2>
        <ul class="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <li
            v-for="project in projects.data.value"
            :key="project.key"
          >
            <NuxtLink
              :to="designProjectPath(project.key)"
              class="flex h-full flex-col gap-1.5 rounded-lg border border-border p-4 hover:bg-muted/50"
              data-testid="design-project-card"
            >
              <span class="flex items-center gap-2 font-medium">
                <Icon
                  name="i-hugeicons-folder-01"
                  class="size-4 text-muted-foreground"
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
                class="text-sm text-muted-foreground"
              >{{ project.components }} component{{ project.components === 1 ? '' : 's' }} · built {{ timeAgo(project.catalog.finishedAt) }} from <span class="font-mono text-xs">{{ project.catalog.commit }}</span></span>
              <span class="font-mono text-xs text-muted-foreground">{{ project.repository }}</span>
            </NuxtLink>
          </li>
        </ul>
      </section>
      <section
        v-if="open.length"
        class="flex flex-col gap-2"
      >
        <h2 class="text-sm font-semibold text-muted-foreground">
          Open sessions
        </h2>
        <ul class="flex flex-col gap-2">
          <DesignSessionRow
            v-for="session in open"
            :key="session.id"
            :session="session"
          />
        </ul>
      </section>
    </template>
  </div>
</template>
