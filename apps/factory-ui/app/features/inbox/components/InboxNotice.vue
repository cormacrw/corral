<script setup lang="ts">
import type { PmMessageItem, ReleaseNotesItem } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { dismissInboxItem, markRead } from '#layers/factory/app/queries/inbox'
import TimeAgo from '#layers/ui/app/components/shared/TimeAgo.vue'

const props = defineProps<{ item: ReleaseNotesItem | PmMessageItem }>()
const read = useMutation(markRead)
const dismiss = useMutation(dismissInboxItem)
const error = computed(() => (dismiss.error.value ?? read.error.value)?.message ?? null)
// By item, not its unread flag: a failed read restores the flag, and
// must not try again in a loop
watch(() => props.item.id, (id) => {
  if (props.item.unread) read.mutate({ type: props.item.type, id })
}, { immediate: true })
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-1 flex-col"
    :aria-label="item.subject"
  >
    <header class="flex shrink-0 items-center gap-3 border-b border-border p-4">
      <AgentAvatar
        :name="item.sender.name"
        size="sm"
      />
      <div class="min-w-0">
        <h1 class="font-semibold wrap-anywhere">
          {{ item.subject }}
        </h1>
        <div
          v-if="item.project"
          class="flex items-center gap-1 text-xs text-muted-foreground"
        >
          <ProjectThumbnail
            :project="item.project"
            :size="18"
          />{{ item.project.name }}
        </div>
        <p class="text-xs text-muted-foreground">
          {{ item.sender.name }} · PM · <TimeAgo :at="item.at" />
        </p>
      </div>
    </header>
    <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <p
        v-if="item.type === 'release_notes'"
        class="font-mono text-sm text-muted-foreground"
      >
        {{ item.fromSha ? `${item.fromSha}…` : 'First deploy · ' }}{{ item.toSha }}
      </p>
      <AppAlert
        v-if="item.resolution"
        title="Resolved"
        :description="item.resolution"
        color="success"
        variant="subtle"
      />
      <p
        v-if="item.type === 'release_notes' && item.notesStatus === 'pending'"
        role="status"
        class="text-sm text-muted-foreground"
      >
        Writing release notes…
      </p>
      <MarkdownText
        v-else
        :text="item.type === 'pm_message' ? item.body : item.notes ?? ''"
        class="text-sm"
      />
      <RouterLink
        v-if="item.type === 'pm_message' && item.sessionId"
        :to="planThreadPath(item.sessionId)"
        class="self-start text-sm text-brand hover:underline"
      >
        Open conversation
      </RouterLink>
      <AppAlert
        v-if="error"
        :title="error"
        color="error"
        variant="subtle"
      />
    </div>
    <footer
      v-if="!item.resolution"
      class="shrink-0 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <AppButton
        label="Dismiss"
        color="neutral"
        variant="outline"
        :loading="dismiss.isPending.value"
        @click="dismiss.mutate({ type: item.type, id: item.id })"
      />
    </footer>
  </section>
</template>
