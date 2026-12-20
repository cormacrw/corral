<script setup lang="ts">
import { useMutation, useQuery } from '@tanstack/vue-query'
import type { PlanMessage } from '@corral/contracts'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { designProjectsQuery, designSessionQuery, sendDesignMessage } from '#layers/design/app/queries/design'
import { DESIGN_PATH, designComponentPath, designProjectPath } from '#layers/design/app/utils/design-routes'
import { sessionStatus, timeAgo } from '#layers/design/app/features/design-module/utils/design'
import type { DesignTurn } from '#layers/design/app/queries/types'

// A live session with a designer (D41): the conversation beside the preview
// on the web, and as two tabs on a phone. The conversation is Chat's own
// components (PlanMessages, PlanLiveTurn, PromptComposer).
definePageMeta({ layout: 'design' })

const route = useRoute()
const router = useRouter()
const device = useDevice()
const id = computed(() => String(route.params.id))
const query = useQuery(computed(() => designSessionQuery(id.value)))
const session = computed(() => query.data.value ?? null)
const projects = useQuery(designProjectsQuery())
const projectName = computed(() => projects.data.value?.find(p => p.key === session.value?.project)?.name ?? session.value?.project ?? '')
useSeoMeta({ title: () => session.value ? `${session.value.title} · Design` : 'Design' })

// The conversation in turns: each turn's messages, then what its rebuild did
const blocks = computed(() => {
  const s = session.value
  if (!s) return []
  const turns = new Map(s.turns.map(t => [t.id, t]))
  const out: { key: string, messages: PlanMessage[], turn: DesignTurn | null }[] = []
  let current: PlanMessage[] = []
  s.messages.forEach((m, index) => {
    current.push({ id: m.id, sessionId: m.sessionId, role: m.role === 'human' ? 'human' : 'pm', kind: m.role === 'human' ? 'message' : m.kind, text: m.text, recommendation: null, options: null, planId: null, runId: m.turnId, createdAt: m.createdAt } as PlanMessage)
    if (m.turnId && s.messages[index + 1]?.turnId !== m.turnId) {
      out.push({ key: m.turnId, messages: current, turn: turns.get(m.turnId) ?? null })
      current = []
    }
  })
  if (current.length) out.push({ key: 'pending', messages: current, turn: null })
  return out
})
const noSteps = computed(() => Object.fromEntries((session.value?.turns ?? []).map(t => [t.id, t.steps])))

const story = computed(() => session.value?.stories.find(s => `${s.componentId}/${s.storyId}` === route.query.story) ?? session.value?.stories[0] ?? null)
const selectStory = (key: string) => router.replace({ query: { ...route.query, story: key } })
const tab = computed({
  get: () => route.query.tab === 'preview' ? 'preview' : 'chat',
  set: value => router.replace({ query: { ...route.query, tab: value } })
})
const stale = computed(() => {
  const s = session.value
  if (!s) return null
  if (s.status === 'rebuilding') return s.preview ? `Rebuilding… showing turn ${s.preview.turn} until it finishes` : 'Building the first preview…'
  if (s.status === 'running') return s.preview ? `${s.designer} is working… showing turn ${s.preview.turn}` : `${s.designer} is working…`
  return null
})
const failedTurn = computed(() => {
  const last = session.value?.turns.at(-1)
  return last?.status === 'build_failed' ? last : null
})

const text = ref('')
const send = useMutation(sendDesignMessage)
async function submit(message: string) {
  try {
    await send.mutateAsync({ id: id.value, text: message })
    return true
  } catch {
    return false
  }
}
const sendOpen = ref(false)
const log = useTemplateRef<HTMLElement>('log')
watch(() => [session.value?.messages.length, session.value?.status], () => nextTick(() => log.value?.scrollTo({ top: log.value.scrollHeight })), { immediate: true })
</script>

<template>
  <div class="flex h-full flex-col">
    <div
      v-if="query.error.value && !session"
      class="p-6"
    >
      <AppLoadError
        title="Could not load the session"
        :description="query.error.value.message"
        :retry="() => query.refetch()"
      />
    </div>
    <div
      v-else-if="!session"
      class="p-6"
    >
      <UiSkeleton class="h-64 w-full" />
    </div>
    <template v-else>
      <header
        class="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-3"
        data-testid="design-session-header"
      >
        <AppBreadcrumb :items="[{ label: 'Design', to: DESIGN_PATH }, { label: projectName, to: designProjectPath(session.project) }, { label: 'Session' }]" />
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div class="flex min-w-0 flex-1 basis-56 flex-col">
            <h1 class="truncate font-semibold">
              {{ session.title }}
            </h1>
            <p class="truncate text-xs text-muted-foreground">
              With {{ session.designer }} · <span class="font-mono">{{ session.branch }}</span>
            </p>
          </div>
          <DesignStatusBadge :status="sessionStatus(session)" />
          <AppButton
            :label="session.versions.length ? `Send v${session.versions.length + 1} to Factory` : 'Send to Factory'"
            icon="i-hugeicons-sent"
            :color="session.latestVersion && !session.changedSinceVersion ? 'neutral' : 'primary'"
            :variant="session.latestVersion && !session.changedSinceVersion ? 'outline' : 'solid'"
            data-testid="design-send"
            @click="sendOpen = true"
          />
        </div>
      </header>

      <!-- Sent: the frozen version and where its build is -->
      <div
        v-if="session.latestVersion"
        class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/50 px-4 py-2 text-sm"
        data-testid="design-session-sent"
      >
        <Icon
          name="i-hugeicons-sent"
          class="size-4 shrink-0 text-success"
        />
        <span class="min-w-0 flex-1 basis-56">
          <span class="font-medium">v{{ session.latestVersion.number }} sent to Factory</span> {{ timeAgo(session.latestVersion.sentAt) }}<template v-if="session.versions.at(-1)?.tasks.length">
            · {{ session.versions.at(-1)!.tasks.map(t => `${t.ref} ${t.status.replace('_', ' ')}`).join(' · ') }}
          </template><template v-else>
            · the Plan session is open
          </template><template v-if="session.changedSinceVersion">
            · this session has changed since
          </template>
        </span>
        <AppButton
          label="Open the Plan session"
          icon="i-hugeicons-bubble-chat"
          color="neutral"
          variant="outline"
          size="xs"
          :to="planThreadPath(session.latestVersion.planSessionId)"
        />
      </div>

      <AppTabs
        v-if="device.isMobile.value"
        v-model="tab"
        :items="[{ label: 'Chat', value: 'chat', icon: 'i-hugeicons-bubble-chat' }, { label: 'Preview', value: 'preview', icon: 'i-hugeicons-view', badge: session.stories.length }]"
        :content="false"
        class="shrink-0 border-b border-border px-4 py-2"
        list-class="w-full"
        data-testid="design-session-tabs"
      />

      <div class="flex min-h-0 flex-1">
        <!-- The conversation -->
        <section
          v-show="!device.isMobile.value || tab === 'chat'"
          :class="['flex min-h-0 min-w-0 flex-col', device.isMobile.value ? 'flex-1' : 'w-[440px] shrink-0 border-e border-border']"
          aria-label="Conversation"
          data-testid="design-session-chat"
        >
          <div
            ref="log"
            class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
          >
            <template
              v-for="block in blocks"
              :key="block.key"
            >
              <PlanMessages
                :session="{ messages: block.messages, plans: [], turnSteps: noSteps, turnSetup: {} }"
                :pm-name="session.designer"
                role-label="Designer"
                :active-run-id="null"
                :latest="null"
                :cant-send="false"
              />
              <DesignTurnBuild
                v-if="block.turn"
                :turn="block.turn"
                :showing="session.preview?.turnId === block.turn.id"
                :preview-turn="session.preview?.turn ?? null"
                @fix="text = 'The catalog build failed after your last turn. Fix it so the preview rebuilds.'"
              />
            </template>
            <RunSystemDivider
              v-if="session.status === 'queued'"
              text="Waiting for a free designer"
            />
            <PlanLiveTurn
              v-if="session.status === 'running'"
              :setup="[]"
              :events="session.live"
              :pm-name="session.designer"
              role-label="Designer"
              working="Working…"
            />
          </div>
          <div :class="['shrink-0 border-t border-border p-3', device.isMobile.value && 'pb-[max(0.75rem,env(safe-area-inset-bottom))]']">
            <PromptComposer
              v-model="text"
              :placeholder="session.status === 'idle' ? `Reply to ${session.designer}…` : session.status === 'rebuilding' ? 'The preview is rebuilding…' : `${session.designer} is working…`"
              :disabled="session.status !== 'idle'"
              :busy="send.isPending.value"
              :draft-key="`design:${session.id}`"
              @submit="submit"
            />
          </div>
        </section>

        <!-- The preview: the session's own bundle, one story at a time -->
        <section
          v-show="!device.isMobile.value || tab === 'preview'"
          class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
          aria-label="Preview"
          data-testid="design-session-preview"
        >
          <div class="flex flex-col gap-2">
            <nav
              aria-label="Stories touched in this session"
              class="flex min-w-0 flex-wrap gap-1"
              data-testid="design-session-stories"
            >
              <button
                v-for="s in session.stories"
                :key="`${s.componentId}/${s.storyId}`"
                type="button"
                :aria-current="s === story ? 'true' : undefined"
                :class="['flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm whitespace-nowrap hover:bg-muted', s === story ? 'border-border bg-muted font-medium' : 'border-transparent text-muted-foreground']"
                @click="selectStory(`${s.componentId}/${s.storyId}`)"
              >
                <span
                  :class="['size-1.5 rounded-full', s.change === 'added' ? 'bg-success' : 'bg-warning']"
                  aria-hidden="true"
                />
                {{ s.componentTitle }} · {{ s.story.title }}
                <span class="sr-only">({{ s.change }})</span>
              </button>
            </nav>
            <!-- The preview's update mode. v1 rebuilds per turn; a live (hot reload) mode would show here -->
            <span
              class="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="design-preview-mode"
            >
              <Icon
                name="i-hugeicons-refresh"
                class="size-3.5"
              />
              Updates after each turn
            </span>
          </div>
          <AppAlert
            v-if="failedTurn"
            color="error"
            variant="subtle"
            icon="i-hugeicons-alert-circle"
            :title="`Turn ${failedTurn.number} didn't build`"
            :description="session.preview ? `This is still turn ${session.preview.turn}'s preview, so it doesn't show the latest changes.` : 'There is no preview yet.'"
            data-testid="design-preview-failed"
          />
          <template v-if="story">
            <DesignStoryFrame
              :src="`/api/design/sessions/${session.id}/preview/${story.story.path}`"
              :component-id="story.componentId"
              :story="story.story"
              :stale="stale"
              class="min-h-72"
            />
            <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <template v-if="session.preview">
                Turn {{ session.preview.turn }} · <span class="font-mono">{{ session.preview.commit }}</span> · built {{ timeAgo(session.preview.builtAt) }} ·
              </template>
              <span>{{ story.change === 'added' ? 'New story' : 'Changed story' }}</span>
              <NuxtLink
                v-if="story.change === 'changed'"
                :to="designComponentPath(session.project, story.componentId, story.storyId)"
                class="text-brand hover:underline"
              >Compare with the catalog</NuxtLink>
            </p>
          </template>
          <div
            v-else
            class="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"
          >
            The preview shows here after the designer's first turn.
          </div>
        </section>
      </div>

      <DesignSendDialog
        v-model:open="sendOpen"
        :session="session"
      />
    </template>
  </div>
</template>
