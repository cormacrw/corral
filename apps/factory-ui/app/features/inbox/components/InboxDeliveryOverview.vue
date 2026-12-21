<script setup lang="ts">
import { shortSha } from '@corral/core'
import type { DeliveryReview, DeliveryReviewFeedback, DeliveryReviewRound, DeliveryReviewTaskRow, Evidence } from '@corral/contracts'
import type { DeliveryInboxItem } from '#layers/factory/app/features/inbox/composables/useInboxView'
import { DELIVERY_REVIEW_MODE, plural } from '#layers/factory/app/utils/labels'
import { evidenceCriterion } from '#layers/factory/app/features/evidence/utils/evidenceFile'
import { evidenceRounds, outdatedLast } from '#layers/factory/app/features/evidence/utils/evidenceRounds'
import InboxEvidenceCarousel from '#layers/factory/app/features/inbox/components/InboxEvidenceCarousel.vue'

// The Overview tab of a delivery in the Inbox (design/inbox.md): one line on what
// changed since the human last looked, the reviewer's notes, screenshots by task, then
// the review mode and size. What stopped a delivery takes the notes' place.
const props = defineProps<{
  item: DeliveryInboxItem
  review: DeliveryReview | null
  rows: DeliveryReviewTaskRow[]
  requestedAt: string | null
  // Newest first
  rounds: DeliveryReviewRound[]
  feedback: DeliveryReviewFeedback | null
  sinceUnavailable: boolean
}>()
defineEmits<{ seeChanges: [] }>()

const viewing = ref<Evidence | null>(null)
const notes = computed(() => (props.rounds[0]?.findings ?? []).filter(f => f.level === 'non_blocking'))
const screenshots = computed(() => props.rows
  .map(row => ({ row, items: evidenceRounds(row.evidence, props.requestedAt).ordered }))
  .sort((a, b) => Number(b.items.some(e => e.state === 'new')) - Number(a.items.some(e => e.state === 'new')))
  .flatMap(({ row, items }) => items
    .filter(e => e.url && e.contentType?.startsWith('image/'))
    .map(evidence => ({ evidence, caption: `${row.ref} · ${evidenceCriterion(evidence, row.criteria)}` })))
  .sort((a, b) => outdatedLast(a.evidence, b.evidence)))
const screenshotFiles = computed(() => screenshots.value.map(s => s.evidence))
const screenshotCaptions = computed(() => Object.fromEntries(screenshots.value.map(s => [s.evidence.id, s.caption])))
// The human's feedback, unless a fix task's title already says it: a fix task
// is titled by its feedback's first sentence (`feedbackFixTitle`)
const quoted = computed(() => {
  const text = props.feedback?.text.trim() ?? ''
  const said = text.replace(/[.!;:,\s]+$/, '').toLowerCase()
  return text && !props.feedback!.fixTasks.some(fix => fix.title.toLowerCase().includes(said)) ? text : null
})
const conflict = computed(() => props.item.type === 'delivery_conflict' ? props.item : null)
const size = computed(() => [
  plural(props.rows.length, 'task'),
  ...(props.review?.pr ? [plural(props.review.pr.totalFiles, 'file')] : [])
].join(' · '))
// A merged delivery names its squash commit; the commit page sits beside the PR
const event = computed(() => props.item.type === 'delivery_activity' ? props.item.event : null)
const squash = computed(() => {
  const sha = event.value === 'merged' ? props.review?.mergeCommitSha : null
  const url = props.review?.pr?.url
  return sha ? { sha: shortSha(sha), url: url ? url.replace(/\/pull\/\d+$/, `/commit/${sha}`) : null } : null
})
const next = computed(() => event.value === 'human_approved' && props.review?.state === 'ready_to_merge'
  ? `CI runs next. Once it passes, Corral squash-merges into ${props.review.targetBranch}.`
  : null)
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-4"
    data-testid="inbox-delivery-overview"
  >
    <!-- Inline, so a long title wraps as one sentence on a phone -->
    <p
      v-if="feedback"
      class="min-w-0 text-sm break-words"
      data-testid="inbox-delivery-since"
    >
      <template v-if="feedback.fixTasks.length">
        <span class="text-muted-foreground">{{ feedback.fixTasks.length === 1 ? 'Fix task' : 'Fix tasks' }}</span>
        <template
          v-for="(fix, i) in feedback.fixTasks"
          :key="fix.id"
        >
          {{ i ? ', ' : ' ' }}<TaskLink :task-ref="fix.ref" /> {{ fix.title }}
        </template>
      </template>
      <span
        v-else
        class="text-muted-foreground"
      >Since your last review</span>
      <span
        v-if="quoted"
        class="text-muted-foreground"
        data-testid="inbox-delivery-feedback"
      > · “{{ quoted }}”</span>
      <span
        class="text-muted-foreground"
        aria-hidden="true"
      > · </span>
      <AppButton
        :label="sinceUnavailable ? 'See only these changes' : `See only these changes (${plural(feedback.totalFiles, 'file')})`"
        variant="link"
        size="sm"
        class="inline-flex h-auto p-0 align-baseline text-sm"
        data-testid="inbox-see-changes"
        @click="$emit('seeChanges')"
      />
    </p>

    <template v-if="conflict">
      <p
        v-if="conflict.stopped"
        class="text-sm break-words"
      >
        {{ conflict.stopped.error }}
      </p>
      <InboxDeliveryDecision
        v-if="conflict.decision"
        :item="{ parentId: conflict.parentId, headSha: conflict.headSha, decision: conflict.decision }"
      />
    </template>

    <p
      v-if="next"
      class="text-sm"
      data-testid="inbox-delivery-next"
    >
      {{ next }}
    </p>
    <p
      v-if="squash"
      class="text-sm"
      data-testid="inbox-delivery-squash"
    >
      Merged as squash commit
      <a
        v-if="squash.url"
        :href="squash.url"
        target="_blank"
        rel="noopener"
        class="font-mono text-brand hover:underline"
      >{{ squash.sha }}</a>
      <span
        v-else
        class="font-mono"
      >{{ squash.sha }}</span>.
    </p>

    <section
      v-if="notes.length"
      class="flex min-w-0 flex-col gap-1.5 text-sm"
      aria-label="Non-blocking notes"
      data-testid="inbox-delivery-notes"
    >
      <h2 class="text-xs font-medium text-muted-foreground">
        Non-blocking {{ notes.length === 1 ? 'note' : 'notes' }}
      </h2>
      <p
        v-for="(note, i) in notes"
        :key="i"
        class="break-words"
      >
        <TaskRefText :text="note.text" />
      </p>
    </section>

    <InboxEvidenceCarousel
      v-if="screenshots.length"
      :shots="screenshots"
      :current="viewing?.id"
      data-testid="inbox-delivery-screenshots"
      @open="viewing = $event"
    />

    <p
      v-if="review && item.type !== 'delivery_conflict'"
      class="text-xs text-muted-foreground"
      data-testid="inbox-delivery-size"
    >
      {{ DELIVERY_REVIEW_MODE[review.reviewMode].label }} · {{ size }}
    </p>
    <EvidenceViewer
      v-model="viewing"
      :files="screenshotFiles"
      :captions="screenshotCaptions"
    />
  </div>
</template>
