<script setup lang="ts">
import type { DesignSessionSummary } from '@corral/contracts'
import { timeAgo } from '#layers/ui/app/lib/time'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { designSessionPath } from '#layers/design/app/utils/design-routes'
import { sessionStatus } from '#layers/design/app/features/design-module/utils/session'

// A session in a list: its title, designer and state, opening the session.
// A sent one says which version went to Factory, with its Plan session.
const props = defineProps<{ session: DesignSessionSummary }>()
const status = computed(() => sessionStatus(props.session))
const version = computed(() => props.session.latestVersion)
</script>

<template>
  <div
    class="relative flex min-w-0 items-center gap-3 rounded-lg border border-border px-3 py-2 hover:bg-muted/50"
    :data-session-id="props.session.id"
    data-testid="design-session-row"
  >
    <Icon
      :name="status.icon"
      :class="['size-4 shrink-0 text-muted-foreground', status.spin && 'animate-spin motion-reduce:animate-none']"
    />
    <span class="flex min-w-0 flex-1 flex-col">
      <NuxtLink
        :to="designSessionPath(props.session.id)"
        class="truncate text-sm font-medium after:absolute after:inset-0"
      >{{ props.session.title }}</NuxtLink>
      <span class="truncate text-xs text-muted-foreground">With {{ props.session.designer }} · {{ props.session.project }} · {{ timeAgo(props.session.updatedAt) }}</span>
    </span>
    <template v-if="version">
      <AppBadge
        :label="props.session.changedSinceVersion ? `Changed since v${version.number}` : `v${version.number} sent to Factory`"
        :color="props.session.changedSinceVersion ? 'warning' : 'success'"
        variant="subtle"
        icon="i-hugeicons-sent"
        class="hidden shrink-0 sm:inline-flex"
        data-testid="design-session-row-version"
      />
      <AppButton
        label="Plan session"
        icon="i-hugeicons-message-01"
        color="neutral"
        variant="outline"
        size="xs"
        class="relative z-10 shrink-0"
        :to="planThreadPath(version.planSessionId)"
        data-testid="design-session-row-plan"
      />
    </template>
    <DesignStatusBadge
      v-if="!version || status.key !== 'idle'"
      :status="status"
    />
  </div>
</template>
