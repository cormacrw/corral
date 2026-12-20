<script setup lang="ts">
import { isActiveRun, ROLE_LABELS } from '@corral/core'
import { computed, ref } from 'vue'
import type { Ref } from 'vue'
import type { AuditEntry, Comment, Evidence, Review, Run, Task } from '@corral/contracts'
import type { AgentRole } from '@corral/core'
import { actorLabel, actorName } from '#layers/factory/app/features/activity/utils/auditText'

// The Activity, Evidence, History and Run tabs of a task (design/task.md)
const props = defineProps<{
  visible: boolean
  task: Task
  taskRef: string
  slug: string
  comments: Comment[]
  history: AuditEntry[]
  runs: Run[]
  evidence: Evidence[]
  reviews: Review[]
  draft: { text: Ref<string> }
  hint: string
  send: (body: string) => Promise<boolean>
}>()

const shell = useShell()
// PR bodies link to ?evidence=1
const tab = ref<'activity' | 'run' | 'evidence' | 'history'>(useRoute().query.evidence ? 'evidence' : 'activity')
const tabs = computed(() => [
  { label: 'Activity', value: 'activity' },
  { label: `Evidence (${props.evidence.length})`, value: 'evidence' },
  { label: 'History', value: 'history' },
  { label: 'Run', value: 'run' }
])

const hasActiveRun = computed(() => props.runs.some(run => isActiveRun(run.state)))
const runAgents = computed(() => new Map(props.runs.map(r => [r.id, r.agentName])))
const pmName = computed(() => shell.agents.find(a => a.role === 'pm')?.name ?? ROLE_LABELS.pm)
const agentName = (role: AgentRole, runId: string | null) => {
  const byRun = runId ? runAgents.value.get(runId) : undefined
  if (byRun) return byRun
  return role === 'pm' ? pmName.value : ROLE_LABELS[role]
}
const authorName = (actor: Comment['author']) => actorName(actor, agentName)
const authorLabel = (actor: Comment['author']) => actorLabel(actor, agentName)
</script>

<template>
  <section class="flex min-h-0 flex-col">
    <AppTabs
      v-model="tab"
      :items="tabs"
      variant="link"
      :content="false"
    >
      <template #trailing="{ item }">
        <span
          v-if="item.value === 'run' && hasActiveRun"
          role="img"
          aria-label="Live"
          class="relative flex size-1.5"
        >
          <span class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-75 motion-reduce:hidden" />
          <span class="relative inline-flex size-full rounded-full bg-primary" />
        </span>
      </template>
    </AppTabs>
    <div
      v-if="tab === 'activity'"
      class="mt-3 flex flex-col gap-3"
    >
      <TaskActivityFeed
        :comments="comments"
        :runs="runs"
        :history="history"
        :author-name="authorName"
      />
      <DraftComposer
        :draft="draft"
        placeholder="Comment…"
        :hint="hint"
        :project="slug || null"
        :draft-key="`task:${taskRef}`"
        @submit="send"
      />
    </div>
    <TaskRunTab
      v-else-if="tab === 'run'"
      :runs="runs"
      :visible="visible"
    />
    <div
      v-else-if="tab === 'evidence'"
      class="mt-3"
    >
      <EvidenceList
        :evidence="evidence"
        :criteria="task.acceptanceCriteria"
        :reviews="reviews"
      />
    </div>
    <TaskHistoryList
      v-else
      :history="history"
      :author-label="authorLabel"
    />
  </section>
</template>
