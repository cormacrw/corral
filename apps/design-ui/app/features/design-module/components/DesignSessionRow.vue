<script setup lang="ts">
import type { DesignSessionSummary } from '#layers/design/app/queries/types'
import { designSessionPath } from '#layers/design/app/utils/design-routes'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { sessionStatus, timeAgo } from '#layers/design/app/features/design-module/utils/design'

// A session in a list: on its component, and on the project's catalog
defineProps<{ session: DesignSessionSummary }>()
</script>

<template>
  <li
    class="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center"
    data-testid="design-session-row"
  >
    <NuxtLink
      :to="designSessionPath(session.id)"
      class="flex min-w-0 flex-1 flex-col gap-0.5 hover:underline"
    >
      <span class="truncate text-sm font-medium">{{ session.title }}</span>
      <span class="truncate text-xs text-muted-foreground">With {{ session.designer }} · <span class="font-mono">{{ session.branch }}</span> · {{ timeAgo(session.updatedAt) }}</span>
    </NuxtLink>
    <div class="flex shrink-0 flex-wrap items-center gap-2">
      <DesignStatusBadge :status="sessionStatus(session)" />
      <AppButton
        v-if="session.latestVersion"
        label="Plan session"
        icon="i-hugeicons-bubble-chat"
        color="neutral"
        variant="outline"
        size="xs"
        :to="planThreadPath(session.latestVersion.planSessionId)"
      />
    </div>
  </li>
</template>
