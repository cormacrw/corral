<script setup lang="ts">
import type { Task } from '@corral/contracts'
import { cardAssignee } from '#layers/factory/app/features/board/utils/board'
import { useShell } from '#layers/factory/app/queries/shell'

// A Board card's assignee: an avatar only, with the name on hover, or a dashed
// circle when the role whose turn it is has no agent yet. The green dot means
// this agent holds the lease, not just that someone is working on the task.
const props = defineProps<{ task: Task }>()
const shell = useShell()
const assignee = computed(() => cardAssignee(props.task))
const name = computed(() => assignee.value === 'human' ? shell.profile?.name.trim() || 'You' : assignee.value?.name ?? 'Unassigned')
const working = computed(() => assignee.value !== 'human' && assignee.value !== null && props.task.lease?.agentId === assignee.value.id)
</script>

<template>
  <AppTooltip :text="name">
    <span
      role="img"
      :aria-label="working ? `${name}, working` : name"
      class="inline-flex shrink-0"
    >
      <AgentAvatar
        v-if="assignee"
        :name="name"
        :src="assignee === 'human' ? shell.profile?.avatarUrl ?? null : undefined"
        :working="working"
        size="xs"
      />
      <Icon
        v-else
        name="i-hugeicons-loading-02"
        class="size-6 text-muted-foreground/70"
        data-testid="card-unassigned"
      />
    </span>
  </AppTooltip>
</template>
