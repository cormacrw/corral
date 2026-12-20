<script setup lang="ts">
import type { InboxItem } from '@corral/contracts'
import { computed } from 'vue'
import { markdownToPlainText } from '#layers/factory/app/utils/markdown'
import { inboxPrefix } from '#layers/factory/app/utils/inbox-kinds'
import TimeAgo from '#layers/ui/app/components/shared/TimeAgo.vue'

// One Inbox row's content, on either layout
const props = defineProps<{ item: InboxItem, mobile?: boolean }>()
const prefix = computed(() => inboxPrefix(props.item))
// Unread is bold, full-strength text, the way a mail client shows it
const tone = computed(() => props.item.unread ? 'text-foreground' : 'text-muted-foreground')
const thread = computed(() => props.item.type === 'plan_thread' ? props.item : null)
const preview = computed(() => markdownToPlainText(props.item.preview))
</script>

<template>
  <AgentAvatar
    :name="item.sender.name"
    :size="mobile ? 'md' : 'xs'"
  />
  <span :class="['min-w-0 flex-1', mobile && 'flex flex-col gap-1', item.unread && 'font-semibold']">
    <span
      v-if="item.unread"
      class="sr-only"
      aria-label="Unread"
    >Unread</span>
    <span :class="['flex items-center gap-2', !mobile && 'text-xs', tone]">
      <span
        v-if="item.type === 'pm_message' && item.unread"
        class="size-2 shrink-0 rounded-full bg-brand"
        aria-hidden="true"
      />
      <span :class="['min-w-0 truncate', tone, item.unread ? 'font-bold' : mobile ? 'font-semibold' : 'font-medium']">{{ item.sender.name }}</span>
      <span :class="['ms-auto flex shrink-0 items-center gap-2 text-xs', tone]">
        <Icon
          v-if="thread?.activeRunId"
          name="i-hugeicons-loading-03"
          class="size-3 animate-spin"
          aria-label="PM working"
        />
        <TimeAgo :at="item.at" />
      </span>
    </span>
    <span :class="[tone, !mobile && 'block truncate text-sm', item.unread ? 'font-bold' : mobile ? 'font-semibold' : 'font-medium']"><span
      v-if="prefix"
      :class="tone"
    >{{ prefix }}: </span>{{ item.subject }}</span>
    <span :class="['line-clamp-2', tone, mobile ? 'text-sm' : 'text-xs']">{{ preview }}</span>
    <span
      v-if="item.type === 'release_notes'"
      :class="['font-mono text-xs', tone, !mobile && 'block']"
    >{{ item.fromSha ? `${item.fromSha}…` : '' }}{{ item.toSha }}</span>
    <!-- Global conversations and messages have no project -->
    <span
      v-if="item.project || thread || item.type === 'pm_message'"
      :class="['flex min-w-0 items-center gap-1 text-xs', tone, mobile ? 'mt-0.5' : 'mt-1']"
    >
      <ProjectThumbnail
        v-if="item.project"
        :project="item.project"
        :size="18"
      />
      <span class="truncate">{{ item.project?.name ?? 'Global' }}<template v-if="mobile && item.taskRef"> · {{ item.taskRef }}</template></span>
    </span>
  </span>
</template>
