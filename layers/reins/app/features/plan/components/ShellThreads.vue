<script setup lang="ts">
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { planAttention } from '#layers/reins/app/features/plan/utils/plan-attention'

// Indented under a parent nav item, or a list of its own (Plan's sidebar)
withDefaults(defineProps<{ nested?: boolean }>(), { nested: true })
const { active, sessions: threads, remove: closeThread } = useOpenPlanSessions()
const shell = useShell()
const projectOf = (id: string | null) => shell.projects.find(p => p.id === id)
const STATUS_DOT: Record<string, string> = { needs_approval: 'bg-primary', question: 'bg-info', failed: 'bg-destructive' }
</script>

<template>
  <div
    v-if="threads.length"
    aria-label="Open chats"
    :class="['flex flex-col gap-0.5', nested && 'ms-3.5 max-h-64 overflow-y-auto overscroll-contain border-s ps-2']"
  >
    <div
      v-for="thread in threads"
      :key="thread.id"
      :class="['group/thread flex min-w-0 items-center rounded-md hover:bg-sidebar-accent', active === thread.id && 'bg-sidebar-accent text-brand']"
      data-testid="plan-thread"
    >
      <NuxtLink
        :to="planThreadPath(thread.id)"
        :title="thread.title"
        :aria-current="active === thread.id ? 'page' : undefined"
        class="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span :class="['truncate', planAttention(thread) && 'font-semibold text-foreground']">{{ thread.title }}</span>
          <span
            v-if="thread.projectId === null"
            class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
          >
            <Icon
              name="i-hugeicons-globe-02"
              class="size-3.5 shrink-0"
              aria-hidden="true"
            />
            <span class="truncate">Global</span>
          </span>
          <span
            v-else-if="projectOf(thread.projectId)"
            class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
          >
            <ProjectThumbnail
              :project="projectOf(thread.projectId)!"
              :size="14"
            />
            <span class="truncate">{{ projectOf(thread.projectId)!.name }}</span>
          </span>
        </span>
        <Icon
          v-if="thread.activeRunId"
          name="i-hugeicons-loading-03"
          class="size-3.5 shrink-0 animate-spin text-muted-foreground"
          aria-label="Juno is working"
        />
        <AppTooltip
          v-else-if="planAttention(thread)"
          :text="planAttention(thread)!"
        >
          <span
            :aria-label="planAttention(thread)!"
            :class="['size-2 shrink-0 rounded-full', STATUS_DOT[thread.status] ?? 'bg-foreground']"
          />
        </AppTooltip>
      </NuxtLink>
      <AppButton
        icon="i-hugeicons-cancel-01"
        size="xs"
        variant="ghost"
        color="neutral"
        :aria-label="`Close ${thread.title}`"
        class="me-1 shrink-0 opacity-0 group-hover/thread:opacity-100 group-focus-within/thread:opacity-100 focus-visible:opacity-100"
        @click="closeThread(thread.id)"
      />
    </div>
  </div>
</template>
