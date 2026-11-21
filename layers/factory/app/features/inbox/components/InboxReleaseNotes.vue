<script setup lang="ts">
import type { ReleaseNotesItem } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { dismissDeployment, markRead } from '#layers/factory/app/queries/inbox'
import TimeAgo from '#layers/ui/app/components/shared/TimeAgo.vue'

const props = defineProps<{ item: ReleaseNotesItem }>()
const read = useMutation(markRead)
const dismiss = useMutation(dismissDeployment)
const error = computed(() => (dismiss.error.value ?? read.error.value)?.message ?? null)
// By deployment, not its unread flag: a failed read restores the flag, and
// must not try again in a loop
watch(() => props.item.deploymentId, (id) => {
  if (props.item.unread) read.mutate({ type: 'release_notes', id })
}, { immediate: true })
</script>

<template>
  <section
    class="flex min-h-0 min-w-0 flex-1 flex-col"
    aria-label="Release notes"
  >
    <header class="flex shrink-0 items-center gap-3 border-b border-border p-4">
      <AgentAvatar
        :name="item.sender.name"
        size="sm"
      />
      <div class="min-w-0">
        <h1 class="font-semibold">
          Release notes
        </h1>
        <div class="flex items-center gap-1 text-xs text-muted-foreground">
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
      <p class="font-mono text-sm text-muted-foreground">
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
        v-if="item.notesStatus === 'pending'"
        role="status"
        class="text-sm text-muted-foreground"
      >
        Writing release notes…
      </p>
      <MarkdownText
        v-else
        :text="item.notes ?? ''"
        class="text-sm"
      />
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
        @click="dismiss.mutate(item.deploymentId)"
      />
    </footer>
  </section>
</template>
