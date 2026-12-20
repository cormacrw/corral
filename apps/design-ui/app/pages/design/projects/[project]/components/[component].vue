<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { designCatalogQuery, designComponentQuery } from '#layers/design/app/queries/design'
import { DESIGN_PATH, designProjectPath, designSessionPath } from '#layers/design/app/utils/design-routes'
import { timeAgo } from '#layers/design/app/features/design-module/utils/design'

// One component of a project's catalog (D41): its stories in the sandboxed
// preview, its props and notes, where it came from and its sessions
definePageMeta({ layout: 'design' })

const route = useRoute()
const router = useRouter()
const key = computed(() => String(route.params.project))
const id = computed(() => String(route.params.component))
const component = useQuery(computed(() => designComponentQuery(key.value, id.value)))
const catalog = useQuery(computed(() => designCatalogQuery(key.value)))
const data = computed(() => component.data.value ?? null)
useSeoMeta({ title: () => data.value ? `${data.value.title} · Design` : 'Design' })

const story = computed(() => data.value?.stories.find(s => s.id === route.query.story) ?? data.value?.stories[0] ?? null)
const select = (storyId: string) => router.replace({ query: { ...route.query, story: storyId } })
const build = computed(() => catalog.data.value?.project.catalog ?? null)
</script>

<template>
  <div class="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 sm:p-6">
    <AppBreadcrumb :items="[{ label: 'Design', to: DESIGN_PATH }, { label: catalog.data.value?.project.name ?? key, to: designProjectPath(key) }, { label: data?.title ?? id }]" />
    <AppLoadError
      v-if="component.error.value && !data"
      title="Could not load the component"
      :description="component.error.value.message"
      :retry="() => component.refetch()"
    />
    <UiSkeleton
      v-else-if="!data || !story"
      class="h-64 w-full"
    />
    <template v-else>
      <div class="flex flex-wrap items-start gap-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <h1 class="text-xl font-semibold">
            {{ data.title }}
          </h1>
          <p class="truncate font-mono text-xs text-muted-foreground">
            {{ data.source }}
          </p>
        </div>
        <DesignNewSession
          :project="key"
          :component="data.id"
          :component-title="data.title"
          label="Start a session"
        />
      </div>

      <!-- Which merged version this is -->
      <div
        class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm"
        data-testid="design-component-origin"
      >
        <Icon
          name="i-hugeicons-git-merge"
          class="size-4 shrink-0 text-muted-foreground"
        />
        <span>
          Last changed by
          <span class="font-medium">{{ data.origin.taskRef ? `${data.origin.taskRef}: ${data.origin.taskTitle}` : 'a commit outside Corral' }}</span>,
          merged {{ timeAgo(data.origin.mergedAt) }} at <span class="font-mono text-xs">{{ data.origin.commit }}</span>
        </span>
        <NuxtLink
          v-if="data.origin.version"
          :to="designSessionPath(data.origin.version.sessionId)"
          class="text-brand hover:underline"
          data-testid="design-component-version"
        >Built from v{{ data.origin.version.number }} of “{{ data.origin.version.sessionTitle }}”</NuxtLink>
        <span
          v-if="build"
          class="text-xs text-muted-foreground sm:ms-auto"
        >Catalog built from <span class="font-mono">{{ build.commit }}</span></span>
      </div>

      <div class="flex flex-col gap-4 lg:flex-row">
        <!-- Stories: a list beside the preview on the web, a scrolling strip on phones -->
        <nav
          aria-label="Stories"
          class="flex shrink-0 gap-1 overflow-x-auto lg:w-48 lg:flex-col lg:overflow-visible"
          data-testid="design-stories"
        >
          <button
            v-for="s in data.stories"
            :key="s.id"
            type="button"
            :aria-current="s.id === story.id ? 'true' : undefined"
            :class="['shrink-0 rounded-md px-3 py-1.5 text-start text-sm whitespace-nowrap hover:bg-muted', s.id === story.id ? 'bg-muted font-medium' : 'text-muted-foreground']"
            @click="select(s.id)"
          >
            {{ s.title }}
          </button>
        </nav>
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <DesignStoryFrame
            :src="`/api/design/projects/${key}/catalog/${story.path}`"
            :component-id="data.id"
            :story="story"
            class="min-h-64"
          />
          <p class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <Icon
              name="i-hugeicons-shield-01"
              class="size-3.5"
            />
            Sandboxed preview of the project's own build · story id <span class="font-mono">{{ data.id }}/{{ story.id }}</span>
          </p>
          <section class="mt-2 flex flex-col gap-2">
            <h2 class="text-sm font-semibold text-muted-foreground">
              This story renders with
            </h2>
            <pre class="overflow-x-auto rounded-md border border-border bg-muted p-3 font-mono text-xs/5">{{ JSON.stringify(story.props, null, 2) }}</pre>
          </section>
        </div>
      </div>

      <section class="flex flex-col gap-2">
        <h2 class="text-sm font-semibold text-muted-foreground">
          Notes
        </h2>
        <MarkdownText
          :text="data.notes"
          class="text-sm"
        />
      </section>

      <section class="flex flex-col gap-2">
        <h2 class="text-sm font-semibold text-muted-foreground">
          Props
        </h2>
        <div class="overflow-x-auto rounded-lg border border-border">
          <table
            class="w-full text-start text-sm"
            data-testid="design-props"
          >
            <thead class="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th class="px-3 py-2 text-start font-medium">
                  Prop
                </th>
                <th class="px-3 py-2 text-start font-medium">
                  Type
                </th>
                <th class="px-3 py-2 text-start font-medium">
                  Default
                </th>
                <th class="px-3 py-2 text-start font-medium">
                  What it does
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="p in data.props"
                :key="p.name"
                class="border-t border-border"
              >
                <td class="px-3 py-2 font-mono text-xs">
                  {{ p.name }}
                </td>
                <td class="px-3 py-2 font-mono text-xs text-muted-foreground">
                  {{ p.type }}
                </td>
                <td class="px-3 py-2 font-mono text-xs text-muted-foreground">
                  {{ p.default ?? '–' }}
                </td>
                <td class="min-w-48 px-3 py-2">
                  {{ p.description }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section
        class="flex flex-col gap-2"
        data-testid="design-component-sessions"
      >
        <h2 class="text-sm font-semibold text-muted-foreground">
          Sessions
        </h2>
        <p
          v-if="!data.sessions.length"
          class="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground"
        >
          No session has touched this component.
        </p>
        <ul
          v-else
          class="flex flex-col gap-2"
        >
          <DesignSessionRow
            v-for="session in data.sessions"
            :key="session.id"
            :session="session"
          />
        </ul>
      </section>
    </template>
  </div>
</template>
