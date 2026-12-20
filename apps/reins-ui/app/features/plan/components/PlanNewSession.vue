<script setup lang="ts">
import { planAttention } from '#layers/reins/app/features/plan/utils/plan-attention'
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import type { AgentRuntime } from '@corral/core'
import { provideFlyoutHost } from '#layers/factory/app/composables/useTaskFlyout'
import { draftsQuery as projectDraftsQuery } from '#layers/factory/app/queries/projects'
import { planSessionsQuery } from '#layers/reins/app/queries/conversations'
import { projectColor } from '#layers/factory/app/utils/labels'
import { usePlanArrivalFocus } from '#layers/reins/app/features/plan/composables/usePlanArrivalFocus'
import { usePlanRunner } from '#layers/reins/app/features/plan/composables/usePlanRunner'
import { usePlanStart } from '#layers/reins/app/features/plan/composables/usePlanStart'

// Plan, new session (design/plan.md): the prompt that starts a session, and
// the scope's Open threads and the project's Drafts under it
const props = defineProps<{ tagline: string, initialProjectId?: string }>()
const shell = useShell()
const device = useDevice()
const { pm, offline, unavailable } = usePlanRunner()
const { projectId, project, runtime, model, runtimeItems, lastRuntime, restoredImages, text, taskRef, busy, start } = usePlanStart(() => props.initialProjectId)
// The attached task and its delivery open beside the composer, or over it on
// phones, which keeps the draft that going to the task's page would lose
provideFlyoutHost({ sheets: true, docked: () => !device.isMobile.value })
// Arriving puts the cursor in the prompt, unless a task or delivery is open beside it
const flyout = useTaskFlyout()
const composer = ref<{ focus: (options?: FocusOptions) => void } | null>(null)
usePlanArrivalFocus(composer, { id: () => 'new', overlay: () => Boolean(flyout.ref.value || flyout.delivery.value) })

const projectItems = computed(() => [{ label: 'Global', value: 'global', project: null }, ...shell.projects.map(p => ({ label: p.name, value: p.id, project: p }))])
const sessions = useQuery(planSessionsQuery()).data
// Phones have no sidebar, so include waiting threads from every scope.
const scopedSessions = computed(() => (sessions.value ?? []).filter(s => s.projectId === (project.value?.id ?? null) || (device.isMobile.value && planAttention(s))))
// The project's Drafts by session, kept current by plan.drafts, which
// follows every propose, approve and discard
const draftsQuery = useQuery(computed(() => ({ ...projectDraftsQuery(project.value?.slug ?? ''), enabled: Boolean(project.value) })))
const drafts = computed(() => draftsQuery.data.value ?? [])
const placeholder = computed(() => {
  if (offline.value && device.isMobile.value) return unavailable.value
  return taskRef.value ? `What should change about ${taskRef.value}? (optional)` : 'Describe what you want to build…'
})
</script>

<template>
  <div class="flex min-h-0 flex-1 max-[1100px]:flex-col">
    <div :class="['flex min-w-0 flex-1 flex-col items-center', device.isMobile.value ? 'shrink-0 justify-start px-4 pb-4 pt-12' : 'min-h-0 overflow-y-auto overscroll-contain p-6']">
      <!-- my-auto, not justify-center: a tall page must still scroll to its top -->
      <div :class="['flex w-full max-w-[720px] flex-col', device.isMobile.value ? 'gap-8' : 'my-auto gap-6']">
        <div class="flex flex-col items-center gap-2 text-center">
          <AgentAvatar
            :name="pm?.name ?? 'PM'"
            size="4xl"
          />
          <h1 class="text-2xl font-semibold">
            {{ props.tagline }}
          </h1>
        </div>

        <PlanRunnerOffline hint="Start the runner, then try again." />

        <PromptComposer
          ref="composer"
          v-model="text"
          :initial-images="restoredImages"
          :placeholder="placeholder"
          :disabled="offline"
          :busy="busy"
          :allow-empty="taskRef !== null"
          :rows="device.isMobile.value ? 5 : 3"
          :submit-icon-only="device.isMobile.value"
          :bare="device.isMobile.value"
          :project="project?.slug"
          draft-key="plan:new"
          @submit="start"
        >
          <template #header>
            <PlanAttachedTask
              v-if="taskRef"
              :task-ref="taskRef"
              @remove="taskRef = null"
            />
          </template>
          <template #send-tools>
            <AppSelectMenu
              v-if="!device.isMobile.value"
              :model-value="runtime"
              :items="runtimeItems"
              value-key="value"
              size="xs"
              variant="ghost"
              icon="i-hugeicons-cpu"
              :search-input="false"
              aria-label="Runtime"
              data-testid="plan-runtime"
              content-class="w-48"
              class="w-auto max-w-40 rounded-full"
              @update:model-value="lastRuntime = $event as AgentRuntime"
            />
            <PlanModelPicker
              v-model="model"
              :runtime="runtime"
            />
          </template>
        </PromptComposer>

        <!-- Phones keep the last project picked. -->
        <div
          v-if="!device.isMobile.value"
          class="-mt-3 flex flex-wrap items-center gap-2"
          data-testid="plan-start-options"
        >
          <AppSelectMenu
            :model-value="project?.id ?? 'global'"
            :items="projectItems"
            value-key="value"
            size="sm"
            :search-input="false"
            aria-label="Project"
            content-class="w-80 max-w-[calc(100vw-2rem)]"
            class="w-auto max-w-56 rounded-full px-3"
            @update:model-value="projectId = $event === 'global' ? null : $event as string"
          >
            <template #item-leading="{ item }">
              <ProjectThumbnail
                v-if="item.project"
                :project="item.project"
                :size="20"
              />
            </template>
            <template #leading>
              <span
                class="size-2.5 rounded-full"
                :style="{ background: project ? projectColor(project) : 'var(--muted-foreground)' }"
              />
            </template>
          </AppSelectMenu>
        </div>

        <p
          v-if="offline && device.isMobile.value"
          class="-mt-3 text-xs text-muted-foreground"
        >
          You can still read the Inbox, the board and past runs.
        </p>

        <PlanOpenThreads
          :key="project?.id ?? 'global'"
          :sessions="scopedSessions"
          :mobile="device.isMobile.value"
        />

        <PlanDrafts
          :sessions="drafts"
          :mobile="device.isMobile.value"
        />
      </div>
    </div>
    <PlanSheets
      v-if="device.isMobile.value"
      :plan="null"
      :previous="null"
    />
    <TaskFlyout v-else />
  </div>
</template>
