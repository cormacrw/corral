<script setup lang="ts">
import { useMutation, useQuery } from '@tanstack/vue-query'
import { errorText } from '@corral/core'
import { timeAgo } from '#layers/ui/app/lib/time'
import { designProjectsQuery, designSessionQuery, sendDesignMessage, stopDesignSession } from '#layers/design/app/queries/design'
import { DESIGN_PATH, designComponentPath, designProjectPath, sessionPreviewUrl } from '#layers/design/app/utils/design-routes'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { STATUS } from '#layers/factory/app/utils/labels'
import { sendLabel } from '#layers/design/app/features/design-module/utils/send'
import { activeTurn, canStop, composerDisabled, failedLatest, sessionStatus, storyKey, turnBuild, turnGroups } from '#layers/design/app/features/design-module/utils/session'

// A live session with a designer (D41): the conversation in a column beside
// the preview, or as Chat and Preview tabs on phones. One turn at a time: the
// composer waits while the designer works and the preview rebuilds. The
// session refetches every 2 s only while a turn is queued, running or
// rebuilding, which brings the live transcript with it.
definePageMeta({ layout: 'design' })

const route = useRoute()
const router = useRouter()
const device = useDevice()
const toast = useToast()
const id = computed(() => String(route.params.id))
const query = useQuery(computed(() => designSessionQuery(id.value)))
const session = computed(() => query.data.value ?? null)
const projects = useQuery(designProjectsQuery())
const projectName = computed(() => projects.data.value?.find(p => p.key === session.value?.project)?.name ?? session.value?.project ?? '')
useSeoMeta({ title: () => session.value ? `${session.value.title} · Design` : 'Design' })

const status = computed(() => session.value ? sessionStatus(session.value) : null)
const groups = computed(() => session.value ? turnGroups(session.value) : [])
const active = computed(() => session.value ? activeTurn(session.value) : null)
const failed = computed(() => session.value ? failedLatest(session.value) : null)
const disabled = computed(() => !session.value || composerDisabled(session.value))
const placeholder = computed(() => {
  const s = session.value
  if (!s) return ''
  if (s.status === 'running') return `${s.designer} is working…`
  if (s.status === 'rebuilding') return 'The preview is rebuilding…'
  if (s.status === 'queued') return 'Waiting for a free designer…'
  return `Reply to ${s.designer}…`
})
// The live transcript shows under the turn's message only while the
// designer works; once it rebuilds, its reply and the rebuild show instead
const showsLive = (group: { turn: { id: string, status: string } | null }) => group.turn?.status === 'running'

// Phones: Chat and Preview tabs, in the URL
const tab = computed(() => route.query.tab === 'preview' ? 'preview' : 'chat')
const setTab = (value: string | number | undefined) => router.replace({ query: { ...route.query, tab: value === 'preview' ? 'preview' : undefined } })
const tabs = computed(() => [
  { label: 'Chat', value: 'chat', icon: 'i-hugeicons-message-01' },
  { label: 'Preview', value: 'preview', icon: 'i-hugeicons-view', badge: session.value?.stories.length ?? 0 }
])

// The chosen story, as component/story in the URL; the first touched until then
const story = computed(() => session.value?.stories.find(s => storyKey(s) === route.query.story) ?? session.value?.stories[0] ?? null)
const select = (key: string) => router.replace({ query: { ...route.query, story: key } })

const text = ref('')
const composer = ref<{ focus: (options?: FocusOptions) => void } | null>(null)
const send = useMutation(sendDesignMessage)
const stop = useMutation(stopDesignSession)
async function reply(message: string) {
  try {
    await send.mutateAsync({ id: id.value, text: message })
    text.value = ''
    return true
  } catch (error) {
    toast.add({ title: 'Could not send', description: errorText(error), color: 'error' })
    return false
  }
}
async function stopTurn() {
  try {
    await stop.mutateAsync(id.value)
  } catch (error) {
    toast.add({ title: 'Could not stop the turn', description: errorText(error), color: 'error' })
  }
}
// Ask for a fix: the request goes in the composer, to be read and sent
function askFix(turn: { number: number, build: { error: string | null } | null }) {
  text.value = `Turn ${turn.number}'s preview didn't build${turn.build?.error ? ` (${turn.build.error})` : ''}. Please fix it so the catalog builds again.`
  if (device.isMobile.value) setTab('chat')
  void nextTick(() => composer.value?.focus())
}

// Keep the newest message in view as the conversation grows
const scroller = ref<HTMLElement | null>(null)
watch(() => [session.value?.messages.length, session.value?.live.length, session.value?.status], () => {
  void nextTick(() => scroller.value?.scrollTo({ top: scroller.value.scrollHeight }))
}, { immediate: true })
const short = (commit: string) => commit.slice(0, 7)

// Send to Factory, and the version it last sent: the strip under the header
// names it, when it was sent, its build tasks and its Plan session
const sending = ref(false)
const sentVersion = computed(() => {
  const s = session.value
  if (!s?.latestVersion) return null
  return s.versions.find(v => v.id === s.latestVersion!.id) ?? s.versions.at(-1) ?? null
})
const taskStatus = (status: string) => (STATUS as Record<string, { label: string } | undefined>)[status]?.label.toLowerCase() ?? status.replaceAll('_', ' ')
</script>

<template>
  <div class="flex h-full min-h-0 w-full min-w-0 flex-col">
    <AppLoadError
      v-if="query.error.value && !session"
      class="m-4"
      title="Could not load the session"
      :description="query.error.value.message"
      :retry="() => query.refetch()"
    />
    <UiSkeleton
      v-else-if="!session"
      class="m-4 h-64"
    />
    <template v-else>
      <header class="flex shrink-0 flex-col gap-2 border-b border-border px-4 pt-3 pb-3 sm:px-4">
        <AppBreadcrumb :items="[{ label: 'Design', to: DESIGN_PATH }, { label: projectName, to: designProjectPath(session.project) }, { label: 'Session' }]" />
        <div class="flex min-w-0 items-start gap-3">
          <div class="flex min-w-0 flex-1 flex-col">
            <h1 class="font-semibold break-words">
              {{ session.title }}
            </h1>
            <p class="truncate text-xs text-muted-foreground">
              With {{ session.designer }} · <span class="font-mono">{{ session.branch }}</span>
            </p>
          </div>
          <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <DesignStatusBadge
              v-if="status && (status.key !== 'idle' || !session.latestVersion)"
              :status="status"
              data-testid="design-session-status"
            />
            <AppBadge
              v-if="session.latestVersion && session.changedSinceVersion"
              :label="`Changed since v${session.latestVersion.number}`"
              color="warning"
              variant="subtle"
              icon="i-hugeicons-edit-02"
              data-testid="design-session-changed"
            />
            <AppBadge
              v-else-if="session.latestVersion"
              :label="`v${session.latestVersion.number} sent to Factory`"
              color="success"
              variant="subtle"
              icon="i-hugeicons-sent"
              data-testid="design-session-sent"
            />
            <AppButton
              :label="sendLabel(session)"
              icon="i-hugeicons-sent"
              :variant="session.latestVersion ? 'outline' : 'solid'"
              :color="session.latestVersion ? 'neutral' : 'primary'"
              size="sm"
              data-testid="design-session-send"
              @click="sending = true"
            />
          </div>
        </div>
      </header>
      <DesignSendDialog
        v-model:open="sending"
        :session="session"
      />

      <div
        v-if="session.latestVersion"
        class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-muted/40 px-4 py-2 text-sm"
        data-testid="design-session-sent-strip"
      >
        <Icon
          name="i-hugeicons-sent"
          class="size-4 shrink-0 text-success"
        />
        <p class="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
          <span class="font-medium">v{{ session.latestVersion.number }} sent to Factory</span>
          <span class="text-muted-foreground">{{ timeAgo(session.latestVersion.sentAt) }}</span>
          <template v-if="sentVersion?.tasks.length">
            <span
              v-for="task in sentVersion.tasks"
              :key="task.ref"
              :data-task-ref="task.ref"
              :data-status="task.status"
              data-testid="design-session-sent-task"
            >· <TaskLink :task-ref="task.ref" /> <span class="text-muted-foreground">{{ taskStatus(task.status) }}</span></span>
          </template>
          <span
            v-else
            class="text-muted-foreground"
          >· The Plan session is open</span>
        </p>
        <AppButton
          label="Open the Plan session"
          icon="i-hugeicons-message-01"
          color="neutral"
          variant="outline"
          size="xs"
          :to="planThreadPath(session.latestVersion.planSessionId)"
          data-testid="design-session-plan-link"
        />
      </div>

      <AppTabs
        v-if="device.isMobile.value"
        :model-value="tab"
        :items="tabs"
        :content="false"
        list-class="w-full"
        trigger-class="flex-1"
        class="shrink-0 px-4 pt-2"
        data-testid="design-session-tabs"
        @update:model-value="setTab"
      />

      <div class="flex min-h-0 flex-1">
        <!-- The conversation -->
        <section
          v-if="!device.isMobile.value || tab === 'chat'"
          :class="['flex min-h-0 min-w-0 flex-col', device.isMobile.value ? 'flex-1' : 'w-[440px] shrink-0 border-e border-border']"
          aria-label="Conversation"
          data-testid="design-session-chat"
        >
          <div
            ref="scroller"
            class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4"
          >
            <template
              v-for="group in groups"
              :key="group.key"
            >
              <PlanMessages
                :session="{ messages: group.messages, plans: [] }"
                :pm-name="session.designer"
                role-label="Designer"
                :active-run-id="null"
                :latest="null"
                :cant-send="disabled"
              />
              <PlanLiveTurn
                v-if="showsLive(group)"
                :setup="[]"
                :events="session.live"
                :pm-name="session.designer"
                role-label="Designer"
                :working="`${session.designer} is working…`"
              />
              <DesignTurnBuild
                v-if="group.turn && turnBuild(group.turn, session)"
                :build="turnBuild(group.turn, session)!"
                @ask-fix="askFix(group.turn)"
              />
            </template>
            <RunSystemDivider
              v-if="session.status === 'queued'"
              text="Waiting for a free designer"
              data-testid="design-session-queued"
            />
          </div>
          <div :class="['shrink-0 border-t border-border p-3', device.isMobile.value && 'pb-[max(0.75rem,env(safe-area-inset-bottom))]']">
            <PromptComposer
              :key="session.id"
              ref="composer"
              v-model="text"
              :placeholder="placeholder"
              :disabled="disabled"
              :busy="send.isPending.value"
              :draft-key="`design:${session.id}`"
              data-testid="design-session-composer"
              @submit="reply"
            >
              <template
                v-if="canStop(session)"
                #send-tools
              >
                <AppButton
                  label="Stop"
                  icon="i-hugeicons-stop"
                  color="neutral"
                  variant="outline"
                  size="xs"
                  :loading="stop.isPending.value"
                  data-testid="design-session-stop"
                  @click="stopTurn"
                />
              </template>
            </PromptComposer>
          </div>
        </section>

        <!-- The preview -->
        <section
          v-if="!device.isMobile.value || tab === 'preview'"
          class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
          aria-label="Preview"
          data-testid="design-session-preview"
        >
          <p
            v-if="!session.stories.length"
            class="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"
          >
            No stories yet. Those the designer adds or changes show here after each turn.
          </p>
          <template v-else>
            <nav
              aria-label="Stories touched"
              class="flex flex-wrap gap-1.5"
              data-testid="design-session-stories"
            >
              <button
                v-for="s in session.stories"
                :key="storyKey(s)"
                type="button"
                :aria-current="story && storyKey(s) === storyKey(story) ? 'true' : undefined"
                :data-change="s.change"
                :class="['flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm hover:bg-muted', story && storyKey(s) === storyKey(story) ? 'border-border bg-muted font-medium' : 'border-transparent text-muted-foreground']"
                data-testid="design-session-story"
                @click="select(storyKey(s))"
              >
                <span
                  :class="['size-1.5 shrink-0 rounded-full', s.change === 'added' ? 'bg-success' : 'bg-warning']"
                  :aria-label="s.change === 'added' ? 'Added' : 'Changed'"
                />
                <span class="truncate">{{ s.componentTitle }} · {{ s.story.title }}</span>
              </button>
            </nav>
          </template>
          <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon
              name="i-hugeicons-refresh"
              class="size-3.5 shrink-0"
            />
            Updates after each turn
          </p>
          <AppAlert
            v-if="failed"
            color="error"
            variant="subtle"
            icon="i-hugeicons-alert-circle"
            :title="`Turn ${failed.number} didn't build`"
            :description="session.preview ? `This is still turn ${session.preview.turn}'s preview, so it doesn't show the latest changes.` : 'There is no preview to show yet.'"
            data-testid="design-preview-build-failed"
          />
          <template v-if="story && session.preview">
            <DesignStoryFrame
              :key="session.preview.turnId"
              :src="sessionPreviewUrl(session.id, story.story.path)"
              :story="story.story"
              class="min-h-80"
            >
              <template #strip>
                <p
                  v-if="active && active.status !== 'queued'"
                  class="flex shrink-0 items-center gap-1.5 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
                  data-testid="design-preview-stale"
                >
                  <Icon
                    name="i-hugeicons-loading-03"
                    class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                  />
                  {{ active.status === 'rebuilding' ? `Rebuilding turn ${active.number}…` : `${session.designer} is working…` }} showing turn {{ session.preview.turn }}
                </p>
              </template>
            </DesignStoryFrame>
            <p
              class="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"
              data-testid="design-preview-footer"
            >
              Turn {{ session.preview.turn }} · <span class="font-mono">{{ short(session.preview.commit) }}</span> · built {{ timeAgo(session.preview.builtAt) }} ·
              <NuxtLink
                v-if="story.change === 'changed'"
                :to="designComponentPath(session.project, story.componentId, story.storyId)"
                class="text-brand hover:underline"
              >Compare with the catalog</NuxtLink>
              <span v-else>New story</span>
            </p>
          </template>
          <p
            v-else-if="story"
            class="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"
          >
            No preview has built yet.
          </p>
        </section>
      </div>
    </template>
  </div>
</template>
