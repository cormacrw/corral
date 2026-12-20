<script setup lang="ts">
import { computed, watch } from 'vue'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import type { Plan, PlanMessage, PlanSessionDetail } from '@corral/contracts'
import { openQuestionId } from '#layers/reins/app/features/plan/utils/plan-questions'
import { isPendingId } from '#layers/factory/app/queries/keys'

// The messages of a Plan conversation. Its own component with what each message
// needs worked out once, so typing in the composer re-renders none of this.
const props = defineProps<{
  session: Pick<PlanSessionDetail, 'messages' | 'plans' | 'turnSteps' | 'turnSetup'>
  liveSetup?: string[]
  pmName: string
  activeRunId: string | null
  latest: Plan | null
  cantSend: boolean
  // The plan start in flight, for its first message
  refining?: string | null
  failed?: boolean
  // The plan floats beside the thread, so its link points there, not the flyout
  planBeside?: boolean
  // What the agent is, after its name. Design's sessions reuse this with a designer (D41).
  roleLabel?: string
}>()
const emit = defineEmits<{ retry: [], answer: [text: string], other: [], stop: [], showPlan: [] }>()
const flyout = useTaskFlyout()
const device = useDevice()

const openQuestion = computed(() => openQuestionId(props.session.messages))

// Rows off screen skip layout and paint (content-visibility), so a long
// thread opens and scrolls quickly; each keeps its size once it's been seen.
// Messages that arrive while the thread is open ease in. The ones it opens
// with are already there, and a sent message taking its placeholder's place
// is one the human has seen, so neither moves.
const arrived = new Set<string>()
let seen = new Set<string>()
let placeholders = new Set<string>()
watch(() => props.session.messages, (messages) => {
  const opening = !messages.some(m => seen.has(m.id))
  if (opening) arrived.clear()
  for (const m of messages) {
    if (opening || seen.has(m.id) || (m.role === 'human' && placeholders.has(m.text))) continue
    arrived.add(m.id)
  }
  seen = new Set(messages.map(m => m.id))
  placeholders = new Set(messages.filter(m => isPendingId(m.id)).map(m => m.text))
}, { immediate: true, flush: 'sync' })

const rows = computed(() => {
  const { messages, plans } = props.session
  const plansById = new Map(plans.map(p => [p.id, p]))
  const replies = new Map<string, string[]>()
  const firsts = new Map<string, string>()
  for (const m of messages) {
    if (m.role !== 'pm' || m.runId === null) continue
    let list = replies.get(m.runId)
    if (!list) {
      list = []
      replies.set(m.runId, list)
    }
    list.push(m.text)
    if (!firsts.has(m.runId)) firsts.set(m.runId, m.id)
  }
  // Single backward pass: each question's answer is the next human message after it
  const answers = new Map<string, string | null>()
  let nextHumanText: string | null = null
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'human') nextHumanText = m.text
    else if (m.kind === 'question') answers.set(m.id, nextHumanText)
  }
  return messages.map((message: PlanMessage) => {
    const { runId } = message
    const first = runId !== null && firsts.get(runId) === message.id
    const live = runId === props.activeRunId
    return {
      message,
      plan: message.planId ? plansById.get(message.planId) ?? null : null,
      // A question or plan can arrive while the turn is still running.
      setup: first ? (live ? props.liveSetup : props.session.turnSetup?.[runId]) : undefined,
      firstOfTurn: first && !live,
      replies: runId === null ? [] : replies.get(runId) ?? [],
      answer: message.kind === 'question' ? answers.get(message.id) ?? null : undefined,
      entering: arrived.has(message.id)
    }
  })
})
</script>

<template>
  <template
    v-for="{ message, plan, firstOfTurn, setup, replies, answer, entering } in rows"
    :key="message.id"
  >
    <RunSystemDivider
      v-for="(line, index) in setup"
      :key="index"
      :text="line"
    />
    <div
      :data-message-id="message.id"
      :class="['flex [contain-intrinsic-block-size:auto_6rem] [content-visibility:auto]', message.role === 'human' ? 'justify-end' : 'justify-start', entering && 'motion-safe:animate-rise-in']"
    >
      <div
        v-if="message.role === 'human'"
        class="max-w-[85%] min-w-0 rounded-lg bg-muted px-3 py-2 text-sm"
      >
        <MarkdownText
          :text="message.text"
          breaks
        />
        <AppBadge
          v-if="props.refining && message.id === props.session.messages[0]?.id"
          variant="subtle"
          class="mt-2"
        >
          Refining <TaskLink
            :task-ref="props.refining"
            class="underline"
          />
        </AppBadge>
        <span
          v-if="props.failed && isPendingId(message.id)"
          class="block text-xs text-destructive"
        >Not sent</span>
      </div>
      <!-- Full width on phones, so a question's answers span the screen -->
      <div
        v-else
        :class="['flex max-w-full min-w-0 gap-2', device.isMobile.value && 'flex-1']"
      >
        <AgentAvatar
          :name="props.pmName"
          size="sm"
        />
        <div :class="['flex min-w-0 flex-col gap-2', device.isMobile.value && 'flex-1']">
          <NuxtLink
            v-if="message.role === 'thread' && message.senderSessionId"
            :to="planThreadPath(message.senderSessionId)"
            class="text-xs text-brand hover:underline"
          >{{ message.senderTitle ?? 'Removed thread' }} · Thread{{ message.kind === 'notification' ? ' notification' : '' }}</NuxtLink>
          <span
            v-else
            class="text-xs text-muted-foreground"
          >{{ message.role === 'thread' ? `${message.senderTitle ?? 'Removed thread'} · Thread` : `${props.pmName} · ${props.roleLabel ?? 'PM'}` }}</span>
          <PlanTurnSteps
            v-if="firstOfTurn"
            :run-id="message.runId!"
            :replies="replies"
            :setup-count="setup?.length"
            :agent-name="props.pmName"
            :steps="props.session.turnSteps?.[message.runId!]"
          />
          <AppAlert
            v-if="message.kind === 'error'"
            color="error"
            variant="subtle"
            :title="message.text"
            :actions="[{ label: 'Retry', onClick: () => emit('retry') }]"
          />
          <PlanConfirmAction
            v-else-if="message.pendingAction"
            :message="message"
          />
          <PlanQuestion
            v-else-if="message.kind === 'question'"
            :message="message"
            :active="message.id === openQuestion"
            :answer="answer"
            :disabled="props.cantSend"
            :stacked="device.isMobile.value"
            @answer="emit('answer', $event)"
            @other="emit('other')"
            @stop="emit('stop')"
          />
          <div
            v-else
            class="text-sm"
          >
            <MarkdownText :text="message.text" />
          </div>
          <button
            v-if="plan"
            type="button"
            :class="['flex max-w-full items-center gap-2 self-start rounded-md border border-border px-3 py-2 text-start text-sm hover:bg-muted', !props.planBeside && flyout.plan.value && 'bg-muted']"
            @click="props.planBeside ? emit('showPlan') : flyout.plan.value ? flyout.close() : flyout.openPlan()"
          >
            <Icon
              name="i-hugeicons-task-done-01"
              class="size-4 shrink-0 text-muted-foreground"
            />
            <span class="min-w-0 truncate">
              <span class="font-medium">Plan v{{ plan.version }}</span> · {{ plan.title }}
            </span>
            <span class="shrink-0 text-xs text-muted-foreground">{{ plan.id === props.latest?.id ? 'Open plan' : `Now v${props.latest?.version}` }}</span>
          </button>
        </div>
      </div>
    </div>
  </template>
</template>
