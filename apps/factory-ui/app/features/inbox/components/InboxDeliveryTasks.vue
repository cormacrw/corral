<script setup lang="ts">
import { shortSha } from '@corral/core'
import { taskPath } from '#layers/factory/app/utils/routes'
import type { DeliveryReviewTaskRow } from '@corral/contracts'

// The Tasks tab of a delivery in the Inbox (design/inbox.md): one row per task,
// opening it. A task with human checks still owed lists them: approving the
// review confirms them (D28).
const props = defineProps<{ rows: DeliveryReviewTaskRow[], requestedAt: string | null, canAct: boolean }>()

const passedBy = (row: DeliveryReviewTaskRow) => row.reviewedBy === 'human' ? 'You passed it' : row.reviewedBy === 'reviewer' ? 'Reviewer passed it' : 'Not passed yet'
const KIND = { fix: 'Fix task', conflict: 'Conflict task' } as const
const kindLabel = (row: DeliveryReviewTaskRow) => row.kind === 'normal' ? null : KIND[row.kind]
// Only what's owed is confirmed here. Other checks were settled on the task.
const visibleCriteria = (row: DeliveryReviewTaskRow) => row.criteria
  .filter(c => row.humanChecks.includes(c.id) || (props.requestedAt && row.evidence.some(e => e.criterionId === c.id)))
  .map(c => ({ ...c, checkedByHuman: row.humanChecks.includes(c.id) }))
const owes = (row: DeliveryReviewTaskRow) => props.canAct && (row.humanReview || row.humanChecks.length > 0)
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-2"
    data-testid="inbox-delivery-tasks"
  >
    <article
      v-for="row in rows"
      :key="row.id"
      class="min-w-0 rounded-lg border border-border"
      data-testid="inbox-delivery-task"
    >
      <NuxtLink
        :to="taskPath(row.ref)"
        class="block min-w-0 px-3 py-2 text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-primary"
      >
        <span class="break-words"><span class="font-mono text-xs text-muted-foreground">{{ row.ref }}</span> {{ row.title }}</span>
      </NuxtLink>
      <p class="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-xs text-muted-foreground">
        <span>{{ passedBy(row) }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ row.criteriaMet }} of {{ row.criteriaTotal }} {{ row.criteriaTotal === 1 ? 'criterion' : 'criteria' }} met</span>
        <template v-if="row.prNumber && row.prUrl">
          <span aria-hidden="true">·</span>
          <a
            :href="row.prUrl"
            target="_blank"
            rel="noopener"
            class="text-brand hover:underline"
          >PR #{{ row.prNumber }}</a>
        </template>
        <template v-else-if="row.integratedCommit">
          <span aria-hidden="true">·</span>
          <a
            :href="row.integratedCommit.url ?? undefined"
            target="_blank"
            rel="noopener"
            class="font-mono text-brand hover:underline"
          >{{ shortSha(row.integratedCommit.sha) }}</a>
        </template>
        <AppBadge
          v-if="kindLabel(row)"
          :label="kindLabel(row)!"
          color="neutral"
          variant="subtle"
          size="sm"
        />
      </p>
      <div
        v-if="owes(row) || (requestedAt && row.evidence.length)"
        class="min-w-0 space-y-2 border-t border-border p-3"
      >
        <p
          v-if="canAct && row.humanReview"
          class="text-sm"
          data-testid="inbox-delivery-flagged"
        >
          Marked for human review · approving confirms you reviewed it
        </p>
        <EvidenceList
          v-if="row.humanChecks.length || (requestedAt && row.evidence.length)"
          :requested-at="requestedAt"
          :evidence="row.evidence"
          :criteria="visibleCriteria(row)"
          :reviews="[]"
          :confirms-on-approve="canAct && row.humanChecks.length > 0"
        />
      </div>
    </article>
  </div>
</template>
