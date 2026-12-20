<script setup lang="ts">
import { computed } from 'vue'
import type { AuditEntry, Comment, Run } from '@corral/contracts'
import TimeAgo from '#layers/ui/app/components/shared/TimeAgo.vue'
import { confirmedByYou, historyText } from '#layers/factory/app/features/activity/utils/auditText'
import { runBadge } from '#layers/factory/app/utils/labels'

const props = defineProps<{ showAllEvents: boolean, comments: Comment[], runs: Run[], history: AuditEntry[], authorName: (actor: Comment['author']) => string }>()

const FEED_ACTIONS = ['task.created', 'task.updated', 'task.transition', 'task.paused', 'task.resumed', 'task.deleted']
const events = computed(() => props.showAllEvents ? props.history : props.history.filter(entry => FEED_ACTIONS.includes(entry.action)))
// Keep the audit outcome and actor when available, even if runs and history load separately.
const auditedEnds = computed(() => new Set(events.value.filter(entry => entry.action === 'run.ended').map(entry => entry.detail.runId)))
const items = computed(() => [
  ...props.comments.map(comment => ({ id: comment.id, at: comment.createdAt, comment, run: null, audit: null })),
  ...props.runs.filter(run => run.error && run.endedAt && !auditedEnds.value.has(run.id)).map(run => ({ id: run.id, at: run.endedAt!, comment: null, run, audit: null })),
  ...events.value.map(audit => ({ id: audit.id, at: audit.createdAt, comment: null, run: null, audit }))
].sort((a, b) => a.at.localeCompare(b.at)))
</script>

<template>
  <template
    v-for="item in items"
    :key="item.id"
  >
    <AuditActivity
      v-if="item.audit"
      :entry="item.audit"
      :text="historyText(item.audit)"
    >
      <template v-if="item.audit.action === 'run.ended' && item.audit.detail.outcome === 'pr_rebased' && item.audit.detail.review">
        <p class="mt-1 text-foreground/80">
          Review choice: {{ item.audit.detail.review }}
        </p>
        <p class="text-muted-foreground">
          Conflicted files:
        </p>
        <ul class="list-inside list-disc text-muted-foreground">
          <li
            v-for="file in (item.audit.detail.conflictedFiles as string[] ?? [])"
            :key="file"
            class="wrap-anywhere font-mono text-xs"
          >
            {{ file }}
          </li>
        </ul>
      </template>
    </AuditActivity>
    <div
      v-else-if="item.comment"
      class="flex gap-2"
    >
      <AgentAvatar
        :name="authorName(item.comment.author)"
        size="xs"
      />
      <div class="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 text-sm">
        <div class="mb-0.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span class="font-medium text-foreground">{{ authorName(item.comment.author) }}<template v-if="confirmedByYou(item.comment.author)"> · confirmed by you</template></span>
          <span><TimeAgo :at="item.comment.createdAt" /></span>
          <AppBadge
            v-if="item.comment.pinned"
            label="Pinned"
            size="xs"
            variant="subtle"
          />
        </div>
        <MarkdownText :text="item.comment.body" />
      </div>
    </div>
    <div
      v-else-if="item.run"
      class="flex gap-2 text-sm"
      data-testid="activity-run-error"
    >
      <span
        class="mx-1.5 mt-1.5 size-2 shrink-0 rounded-full bg-destructive"
        aria-hidden="true"
      />
      <p class="min-w-0 flex-1 text-muted-foreground">
        <span class="font-medium text-foreground">{{ item.run.agentName }}</span>
        run #{{ item.run.number }} ended {{ runBadge(item.run).label.toLowerCase() }}: {{ item.run.error }}
        <span class="text-xs">· <TimeAgo :at="item.run.endedAt!" /></span>
      </p>
    </div>
  </template>
  <p
    v-if="items.length === 0"
    class="text-sm text-muted-foreground"
  >
    No comments yet.
  </p>
</template>
