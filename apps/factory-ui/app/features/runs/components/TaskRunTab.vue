<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { isActiveRun, ROLE_LABELS } from '@corral/core'
import type { Run } from '@corral/contracts'
import { runTranscriptQuery } from '#layers/factory/app/queries/runs'
import { runBadge, runTokens } from '#layers/factory/app/utils/labels'
import { runPath } from '#layers/factory/app/utils/routes'

const props = defineProps<{ runs: Run[], visible: boolean }>()
const picking = ref(false)
const selectedId = ref<string>()
// Factory lists runs newest first. Follow the active run until the reader picks one.
const run = computed(() => props.runs.find(r => r.id === selectedId.value)
  ?? props.runs.find(r => isActiveRun(r.state))
  ?? props.runs[0])
const tokens = computed(() => run.value && runTokens(run.value))
const { data: events, error, refetch } = useQuery(computed(() => ({
  ...runTranscriptQuery(run.value?.id ?? ''),
  enabled: props.visible && !!run.value
})))
</script>

<template>
  <p
    v-if="!run"
    role="status"
    class="mt-3 text-sm text-muted-foreground"
  >
    No agent has run on this task yet.
  </p>
  <div
    v-else
    class="mt-3 flex min-w-0 flex-col gap-3"
  >
    <header class="flex items-center gap-2 text-xs">
      <AppPopover
        v-if="runs.length > 1"
        v-model:open="picking"
        :content="{ align: 'start' }"
        content-class="max-h-72 overflow-y-auto p-1"
      >
        <AppButton
          :label="`${run.agentName} · Run #${run.number}`"
          trailing-icon="i-hugeicons-arrow-down-01"
          variant="outline"
          color="neutral"
          size="xs"
        />
        <template #content>
          <button
            v-for="option in runs"
            :key="option.id"
            type="button"
            :aria-current="option.id === run.id || undefined"
            class="flex w-full items-center gap-2 rounded-sm p-2 text-sm hover:bg-muted aria-current:bg-muted"
            @click="selectedId = option.id; picking = false"
          >
            #{{ option.number }} {{ option.agentName }}
            <span class="text-xs text-muted-foreground">{{ ROLE_LABELS[option.role] }}</span>
            <AppBadge
              class="ms-auto"
              variant="subtle"
              size="xs"
              v-bind="runBadge(option)"
            />
          </button>
        </template>
      </AppPopover>
      <span
        v-else
        class="font-medium"
      >{{ run.agentName }} · Run #{{ run.number }}</span>
      <span
        class="min-w-0 truncate text-muted-foreground"
        :title="tokens"
      >
        <ElapsedTime
          :from="run.startedAt"
          :to="run.endedAt"
        /> · {{ tokens }}
      </span>
      <AppBadge
        v-bind="runBadge(run)"
        variant="subtle"
        size="xs"
      />
      <AppButton
        class="ms-auto"
        :to="runPath(run.agentName, run.id)"
        :aria-label="`Open run on ${run.agentName}’s page`"
        icon="i-hugeicons-arrow-up-right-01"
        variant="ghost"
        color="neutral"
        size="xs"
      />
    </header>
    <RunTimingBreakdown
      v-if="run.timings"
      :key="`timings-${run.id}`"
      :run="run"
    />
    <AppButton
      v-if="error"
      label="Retry loading transcript"
      class="self-start"
      variant="outline"
      size="sm"
      @click="refetch()"
    />
    <RunTranscript
      v-if="events"
      :key="run.id"
      :events="events"
      inline
      :live="isActiveRun(run.state)"
      :agent-name="run.agentName"
    />
    <UiSkeleton
      v-else-if="!error"
      class="h-12 w-full"
    />
  </div>
</template>
