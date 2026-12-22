<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { timeAgo } from '#layers/ui/app/lib/time'
import { designCatalogQuery, designComponentQuery } from '#layers/design/app/queries/design'
import { DESIGN_PATH, catalogFileUrl, designProjectPath, designSessionPath } from '#layers/design/app/utils/design-routes'

// One component of a project's catalog (D41): its stories in the sandboxed
// preview, the props each renders with, its notes and props table, and which
// merged version it is
definePageMeta({ layout: 'design' })

const route = useRoute()
const router = useRouter()
const key = computed(() => String(route.params.project))
const id = computed(() => String(route.params.component))
const component = useQuery(computed(() => designComponentQuery(key.value, id.value)))
const catalog = useQuery(computed(() => designCatalogQuery(key.value)))
const data = computed(() => component.data.value ?? null)
useSeoMeta({ title: () => data.value ? `${data.value.title} · Design` : 'Design' })

// The chosen story is in the URL; the first one until a story is chosen
const story = computed(() => data.value?.stories.find(s => s.id === route.query.story) ?? data.value?.stories[0] ?? null)
const select = (storyId: string) => router.replace({ query: { ...route.query, story: storyId } })
const build = computed(() => catalog.data.value?.project.catalog ?? null)
const short = (commit: string) => commit.slice(0, 7)
const starting = ref(false)
</script>

<template>
  <div class="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-5 p-4 sm:p-6">
    <AppBreadcrumb :items="[{ label: 'Design', to: DESIGN_PATH }, { label: catalog.data.value?.project.name ?? key, to: designProjectPath(key) }, { label: data?.title ?? id }]" />
    <AppLoadError
      v-if="component.error.value && !data"
      title="Could not load the component"
      :description="component.error.value.message"
      :retry="() => component.refetch()"
    />
    <UiSkeleton
      v-else-if="!data"
      class="h-64 w-full"
    />
    <template v-else>
      <div class="flex min-w-0 items-start gap-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <h1 class="text-xl font-semibold break-words">
            {{ data.title }}
          </h1>
          <p
            class="truncate font-mono text-xs text-muted-foreground"
            :title="data.source"
          >
            {{ data.source }}
          </p>
        </div>
        <AppButton
          label="Start a session"
          icon="i-hugeicons-message-add-01"
          class="shrink-0"
          data-testid="design-start-session"
          @click="starting = true"
        />
      </div>
      <DesignNewSession
        v-model:open="starting"
        :project="key"
        :component-id="data.id"
        :title="`Start a session on ${data.title}`"
      />

      <!-- Which merged version this is -->
      <div
        class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm"
        data-testid="design-component-origin"
      >
        <Icon
          name="i-hugeicons-git-merge"
          class="size-4 shrink-0 text-muted-foreground"
        />
        <span class="min-w-0 break-words">
          Last changed by
          <template v-if="data.origin.taskRef"><TaskLink
            :task-ref="data.origin.taskRef"
            class="font-medium"
          /><span
            v-if="data.origin.taskTitle"
            class="font-medium"
          >: {{ data.origin.taskTitle }}</span></template>
          <span
            v-else
            class="font-medium"
          >a commit outside Corral</span>,
          merged {{ timeAgo(data.origin.mergedAt) }} at <span class="font-mono text-xs">{{ short(data.origin.commit) }}</span>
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
        >Catalog built from <span class="font-mono">{{ short(build.commit) }}</span></span>
      </div>

      <p
        v-if="!story"
        class="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"
      >
        This component has no stories to show.
      </p>
      <div
        v-else
        class="flex min-w-0 flex-col gap-4 lg:flex-row"
      >
        <!-- Stories: a list beside the preview on the web, a scrolling strip on phones -->
        <nav
          aria-label="Stories"
          class="-mx-4 flex shrink-0 gap-1 overflow-x-auto px-4 lg:mx-0 lg:w-48 lg:flex-col lg:overflow-visible lg:px-0"
          data-testid="design-stories"
        >
          <button
            v-for="s in data.stories"
            :key="s.id"
            type="button"
            :aria-current="s.id === story.id ? 'true' : undefined"
            :class="['shrink-0 rounded-md px-3 py-1.5 text-start text-sm whitespace-nowrap hover:bg-muted', s.id === story.id ? 'bg-muted font-medium' : 'text-muted-foreground']"
            data-testid="design-story"
            @click="select(s.id)"
          >
            {{ s.title }}
          </button>
        </nav>
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <DesignStoryFrame
            :src="catalogFileUrl(key, story.path)"
            :story="story"
            class="min-h-64"
          />
          <p class="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <Icon
              name="i-hugeicons-shield-01"
              class="size-3.5 shrink-0"
            />
            Sandboxed preview of the project's own build · story id <span
              class="font-mono break-all"
              data-testid="design-story-id"
            >{{ data.id }}/{{ story.id }}</span>
          </p>
          <section class="mt-2 flex min-w-0 flex-col gap-2">
            <h2 class="text-sm font-semibold text-muted-foreground">
              This story renders with
            </h2>
            <pre
              class="overflow-x-auto rounded-md border border-border bg-muted p-3 font-mono text-xs/5"
              data-testid="design-story-props"
            >{{ JSON.stringify(story.props, null, 2) }}</pre>
          </section>
        </div>
      </div>

      <section
        v-if="data.notes"
        class="flex min-w-0 flex-col gap-2"
      >
        <h2 class="text-sm font-semibold text-muted-foreground">
          Notes
        </h2>
        <MarkdownText
          :text="data.notes"
          class="text-sm"
        />
      </section>

      <section
        v-if="data.props.length"
        class="flex min-w-0 flex-col gap-2"
      >
        <h2 class="text-sm font-semibold text-muted-foreground">
          Props
        </h2>
        <!-- On phones the table scrolls inside its card rather than past the edge -->
        <div
          class="max-w-full overflow-x-auto rounded-lg border border-border"
          data-testid="design-props-scroll"
        >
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
                <td class="px-3 py-2 font-mono text-xs whitespace-nowrap">
                  {{ p.name }}
                </td>
                <td class="px-3 py-2 font-mono text-xs text-muted-foreground">
                  {{ p.type }}
                </td>
                <td class="px-3 py-2 font-mono text-xs whitespace-nowrap text-muted-foreground">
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
        class="flex min-w-0 flex-col gap-2"
        data-testid="design-component-sessions"
      >
        <h2 class="text-sm font-semibold text-muted-foreground">
          Sessions
        </h2>
        <ul
          v-if="data.sessions.length"
          class="flex flex-col gap-2"
        >
          <li
            v-for="session in data.sessions"
            :key="session.id"
          >
            <DesignSessionRow :session="session" />
          </li>
        </ul>
        <p
          v-else
          class="text-sm text-muted-foreground"
        >
          No sessions on this component yet. Start one to try a change with a designer.
        </p>
      </section>
    </template>
  </div>
</template>
