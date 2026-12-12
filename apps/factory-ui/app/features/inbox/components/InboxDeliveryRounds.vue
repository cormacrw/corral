<script setup lang="ts">
import type { DeliveryReviewRound } from '@corral/contracts'
import { verdictMark } from '#layers/factory/app/features/inbox/utils/inbox-summary'
import { timeAgo } from '#layers/factory/app/utils/labels'

// The Review tab of a delivery in the Inbox (design/inbox.md): for every round,
// the integration findings first, then the reviewer's summary. Newest first.
defineProps<{ rounds: DeliveryReviewRound[] }>()
</script>

<template>
  <ol
    class="flex min-w-0 flex-col gap-5"
    data-testid="inbox-delivery-rounds"
  >
    <li
      v-for="r in rounds"
      :key="r.round"
      class="flex min-w-0 flex-col gap-2 text-sm"
    >
      <p class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
        <Icon
          :name="verdictMark(r.verdict === 'approved').icon"
          :class="['size-4 shrink-0', verdictMark(r.verdict === 'approved').color]"
        />
        <span><span class="font-medium text-foreground">{{ r.reviewer.name }}</span> {{ r.verdict === 'approved' ? 'approved' : 'requested changes' }} · round {{ r.round }} · {{ timeAgo(r.at) }}</span>
      </p>
      <ul
        v-if="r.findings.length"
        class="flex min-w-0 flex-col gap-1.5"
        data-testid="inbox-delivery-findings"
      >
        <li
          v-for="(finding, i) in r.findings"
          :key="i"
          class="flex min-w-0 items-start gap-2"
        >
          <AppBadge
            :label="finding.level === 'blocking' ? 'Blocking' : 'Non-blocking'"
            :color="finding.level === 'blocking' ? 'warning' : 'neutral'"
            variant="subtle"
            size="sm"
            class="shrink-0"
          />
          <span class="min-w-0 break-words"><TaskRefText :text="finding.text" /><template v-if="finding.taskRefs.length"> · <TaskRefText :text="finding.taskRefs.join(', ')" /></template></span>
        </li>
      </ul>
      <MarkdownText
        :text="r.summary"
        class="break-words"
      />
    </li>
  </ol>
</template>
