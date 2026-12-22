<script setup lang="ts">
import type { DesignSessionSummary } from '@corral/contracts'
import { timeAgo } from '#layers/ui/app/lib/time'
import { designSessionPath } from '#layers/design/app/utils/design-routes'
import { sessionStatus } from '#layers/design/app/features/design-module/utils/session'

// A session in a list: its title, designer and state, opening the session
const props = defineProps<{ session: DesignSessionSummary }>()
const status = computed(() => sessionStatus(props.session))
</script>

<template>
  <NuxtLink
    :to="designSessionPath(props.session.id)"
    class="flex min-w-0 items-center gap-3 rounded-lg border border-border px-3 py-2 hover:bg-muted/50"
    :data-session-id="props.session.id"
    data-testid="design-session-row"
  >
    <Icon
      :name="status.icon"
      :class="['size-4 shrink-0 text-muted-foreground', status.spin && 'animate-spin motion-reduce:animate-none']"
    />
    <span class="flex min-w-0 flex-1 flex-col">
      <span class="truncate text-sm font-medium">{{ props.session.title }}</span>
      <span class="truncate text-xs text-muted-foreground">With {{ props.session.designer }} · {{ props.session.project }} · {{ timeAgo(props.session.updatedAt) }}</span>
    </span>
    <span
      v-if="props.session.latestVersion"
      class="hidden shrink-0 text-xs text-muted-foreground sm:inline"
    >v{{ props.session.latestVersion.number }} sent to Factory</span>
    <DesignStatusBadge :status="status" />
  </NuxtLink>
</template>
