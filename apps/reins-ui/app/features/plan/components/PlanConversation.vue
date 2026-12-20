<script setup lang="ts">
import { projectColor } from '#layers/factory/app/utils/labels'
import { planPath, planThreadPath } from '#layers/factory/app/utils/routes'
import { computed, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { provideFlyoutHost } from '#layers/factory/app/composables/useTaskFlyout'
import { planNavOrder } from '#layers/reins/app/features/plan/utils/plan-attention'
import { STOP_ASKING } from '#layers/reins/app/features/plan/utils/plan-questions'
import { usePlanArrivalFocus } from '#layers/reins/app/features/plan/composables/usePlanArrivalFocus'
import { useReinsShell } from '#layers/reins/app/queries/shell'
import { usePlanThread } from '#layers/reins/app/features/plan/composables/usePlanThread'
import { useRestoredStart } from '#layers/reins/app/features/plan/composables/usePlanStart'
import { usePlanThreadScroll } from '#layers/reins/app/features/plan/composables/usePlanThreadScroll'

// A Plan conversation (design/plan.md)
const props = defineProps<{ sessionId: string }>()
const router = useRouter()
const shell = useShell()
const flyout = useTaskFlyout()
const device = useDevice()
provideFlyoutHost({ sheets: true, docked: () => !device.isMobile.value })
const id = () => props.sessionId

// The session event can take the thread out of the nav before either the
// approval response or the PM's final reply arrives. Keep its position in the
// last order the sidebar showed it in: tabs, then waiting threads without one.
const { threads, remove } = usePlanThreads()
const reins = useReinsShell()
const nav = computed(() => planNavOrder(threads.value, reins.sessions))
let order: string[] = []
watch([id, nav], ([current, shown], [previous]) => {
  if (current !== previous || shown.includes(current)) order = shown
}, { immediate: true })

// Phones start fresh. Desktop prefers the next thread in the nav, then the previous.
function nextPath() {
  const open = new Set(reins.sessions.filter(s => !s.closed).map(s => s.id))
  const shown = new Set(nav.value)
  const neighbors = order.filter(thread => thread === id() || (shown.has(thread) && open.has(thread)))
  const index = neighbors.indexOf(id())
  const next = neighbors[index + 1] ?? neighbors[index - 1]
  return !device.isMobile.value && next ? planThreadPath(next) : planPath()
}

// Asked for before the approved thread loses its tab, which would otherwise
// list it again as a waiting thread until its session event arrives
const { pending, starting, detail, session, accepted, waitingForStart, error, latest, previous, activeRunId, liveTurn, pm, text, taskRef, busy, approving, cantApprove, cantSend, savingModel, setModel, send, quick, approve }
  = usePlanThread(id, {
    moveOn: () => {
      const path = nextPath()
      return () => router.replace(path)
    }
  })

// Only follow a closure observed here. Opening an already approved plan
// should leave it readable. Button approvals handle their own navigation.
let closedDuringTurn = false
watch([session, activeRunId, latest], ([current, run, plan], [previous, previousRun, previousPlan]) => {
  if (!current?.closed || current.id !== previous?.id || approving.value) {
    closedDuringTurn = false
    return
  }
  // A refresh can deliver approval and the end of the turn together.
  // An older approved plan can also be present on an ordinary manual close.
  const justApproved = previousPlan?.status === 'proposed' && plan?.status === 'approved'
  if (!previous.closed && (run || previousRun || justApproved)) closedDuringTurn = true
  if (closedDuringTurn && !run) {
    closedDuringTurn = false
    const path = nextPath()
    remove(current.id)
    void router.replace(path)
  }
})
// Streaming work shouldn't re-render the saved messages. They only need
// setup once this turn posts a message, and only when those lines change.
const postedSetup = computed<string[] | undefined>((previous) => {
  const { posted, setup } = liveTurn.value
  if (!posted) return undefined
  return previous?.length === setup.length && previous.every((line, i) => line === setup[i]) ? previous : setup
})
const restored = useRestoredStart()
const pmName = computed(() => pm.value?.name ?? 'PM')
const project = computed(() => shell.projects.find(p => p.id === session.value?.projectId) ?? null)
// On a phone the header names the conversation and its project, and goes back
// to a new one; it takes the full height, with no tab bar
const mobilePage = computed(() => ({
  title: session.value?.title ?? 'Chat', eyebrow: project.value?.name ?? 'Global', back: planPath(), backLabel: 'Back to Chat',
  dot: project.value ? projectColor(project.value) : null
}))
const load = () => detail.refetch()
const composer = ref<{ focus: (options?: FocusOptions) => void } | null>(null)
useSeoMeta({ title: () => `${session.value?.title ?? 'Plan'} · Corral` })

async function backToPrompt() {
  if (!starting.value) return
  restored.value = starting.value
  await router.push(planPath())
}

// Desktop floats the latest plan beside the thread when the column has room
// for both (.corral/wiki/plan-beside-thread.md): the card's 340px and its
// margins, next to a thread of at least 480px. Narrower, the plan opens in
// the flyout as before. Phones keep the pill and sheets.
const column = ref<HTMLElement | null>(null)
const { width: columnWidth } = useElementSize(column)
const BESIDE = 364 // the card, its 24px gap and 16px right margin, less the log's 16px padding
const beside = computed(() => !device.isMobile.value && Boolean(latest.value) && columnWidth.value >= 32 + 480 + BESIDE)
// The thread stays centred while the card fits to its right, then moves left
const threadStyle = computed(() => beside.value ? { marginInline: `auto max(${BESIDE}px, calc((100% - 768px) / 2))` } : undefined)
const card = ref<HTMLElement | null>(null)

// Narrow desktop opens a waiting plan in the flyout on arrival, once the
// column is measured; phones keep the conversation visible.
watch([() => latest.value?.id, () => columnWidth.value > 0], ([planId, measured]) => {
  if (device.isMobile.value || !measured || beside.value) return
  if (planId && latest.value?.status === 'proposed' && !flyout.ref.value && !flyout.delivery.value && !flyout.plan.value) flyout.openPlan({ replace: true })
}, { immediate: true })
// A ?plan link opens the page with the card showing instead of the flyout
watch([beside, flyout.plan], ([shown, inFlyout]) => {
  if (shown && inFlyout) void flyout.close()
}, { immediate: true })

// Arriving on a thread puts the cursor in the reply, unless a flyout is open
// or the watch above is about to open the plan in it. That is only known once
// the session has loaded and the column is measured.
usePlanArrivalFocus(composer, {
  id,
  ready: () => Boolean(session.value) && columnWidth.value > 0,
  overlay: () => Boolean(flyout.ref.value || flyout.delivery.value) || (!beside.value && (flyout.plan.value || latest.value?.status === 'proposed'))
})

const { log, content, onLogScroll } = usePlanThreadScroll(() => {
  const last = session.value?.messages.at(-1)
  return {
    threadId: session.value?.id,
    messageId: last?.id,
    human: last?.role === 'human',
    questionId: last?.kind === 'question' ? last.id : undefined,
    revision: liveTurn.value.setup.length + liveTurn.value.events.length
  }
})
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <!-- Focused mobile conversations keep their compact header. -->
    <MobilePageHeader
      v-if="device.isMobile.value"
      compact
      :page="mobilePage"
    >
      <template #actions>
        <PlanCloseThread
          v-if="session && accepted"
          :session="session"
          menu
        />
        <AppButton
          :to="planPath()"
          icon="i-hugeicons-add-01"
          variant="ghost"
          color="neutral"
          aria-label="New session"
        />
      </template>
    </MobilePageHeader>
    <div class="flex min-h-0 flex-1 max-[1100px]:flex-col">
      <div
        ref="column"
        class="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <PlanSessionHeader
          v-if="!device.isMobile.value"
          :session="session"
          :closable="accepted"
        />
        <PlanRelatedThreads
          :session-id="props.sessionId"
          :parent-session-id="session?.parentSessionId"
        />
        <AppLoadError
          v-if="error && !session"
          :title="error"
          :retry="load"
          class="m-4 w-auto"
        />
        <div
          v-else-if="detail.isPending.value && !session"
          class="flex flex-col gap-3 p-6"
        >
          <UiSkeleton class="h-10 w-2/3" />
          <UiSkeleton class="h-24 w-full" />
        </div>
        <div
          v-else-if="session"
          class="relative flex min-h-0 flex-1 flex-col"
        >
          <div
            ref="log"
            role="log"
            aria-live="polite"
            class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
            @scroll.passive="onLogScroll"
          >
            <div
              ref="content"
              :class="['flex max-w-[768px] flex-col gap-4', !beside && 'mx-auto w-full']"
              :style="threadStyle"
            >
              <PlanMessages
                :session="session"
                :pm-name="pmName"
                :active-run-id="activeRunId"
                :live-setup="postedSetup"
                :latest="latest"
                :cant-send="cantSend"
                :refining="starting?.taskRef"
                :failed="starting?.state === 'failed'"
                :plan-beside="beside"
                @show-plan="card?.focus()"
                @retry="send('Please continue.')"
                @answer="quick"
                @other="composer?.focus()"
                @stop="quick(STOP_ASKING)"
              />
              <AppAlert
                v-if="starting?.state === 'failed'"
                color="error"
                title="Message not sent"
                :description="starting.error ?? undefined"
                :actions="[{ label: 'Retry', onClick: () => pending.start(props.sessionId) }, { label: 'Back to prompt', onClick: backToPrompt }]"
              />
              <PlanLiveTurn
                v-if="activeRunId || waitingForStart"
                :events="liveTurn.events"
                :setup="liveTurn.posted ? [] : liveTurn.setup"
                :pm-name="pmName"
                :working="project ? 'Reading the code, wiki and board…' : 'Checking the board…'"
              />
            </div>
          </div>
          <!-- Over the log rather than in it, so it stays put and doesn't change what the scroll measures -->
          <div
            v-if="beside && latest"
            ref="card"
            tabindex="-1"
            data-testid="plan-beside"
            class="absolute top-4 right-4 flex max-h-[calc(100%-2rem)] w-85 flex-col overflow-hidden rounded-lg border border-border bg-background shadow-sm focus-visible:outline-2 focus-visible:outline-primary"
          >
            <PlanDetail
              :plan="latest"
              :previous="previous"
              :approving-to="approving?.planId === latest.id ? approving.to : null"
              :disabled="cantApprove"
              card
              @approve="approve(latest, $event)"
            />
          </div>
        </div>

        <PlanPill
          v-if="device.isMobile.value && latest && !flyout.plan.value"
          :plan="latest"
          @open="flyout.openPlan()"
        />
        <PlanReplyComposer
          ref="composer"
          v-model:text="text"
          v-model:task-ref="taskRef"
          :session-id="props.sessionId"
          :session="session"
          :project="project"
          :busy="busy || approving !== null || savingModel"
          :model-disabled="!accepted || savingModel || busy"
          :cant-send="cantSend"
          @model="setModel"
          @send="send"
          @grill="quick($event, false)"
        />
      </div>
      <PlanSheets
        v-if="device.isMobile.value"
        :plan="latest"
        :previous="previous"
        :approving-to="approving?.to ?? null"
        :disabled="cantApprove"
        @approve="latest && approve(latest, $event)"
      />
      <TaskFlyout v-else>
        <template
          v-if="latest && !beside"
          #plan
        >
          <PlanDetail
            :plan="latest"
            :previous="previous"
            :approving-to="approving?.planId === latest.id ? approving.to : null"
            :disabled="cantApprove"
            @approve="approve(latest, $event)"
            @close="flyout.close()"
          />
        </template>
      </TaskFlyout>
    </div>
  </div>
</template>
