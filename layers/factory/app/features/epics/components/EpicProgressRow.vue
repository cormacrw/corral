<script setup lang="ts">
import { epicPath } from '#layers/factory/app/utils/routes'
import type { Epic } from '@corral/contracts'

// With an epic, the row also shows its review mode, review state and PR
defineProps<{ id: string, title: string, merged: number, total: number, epic?: Epic }>()
</script>

<template>
  <div>
    <div class="flex justify-between gap-2 text-sm">
      <NuxtLink
        v-if="id !== 'none'"
        :to="epicPath(id)"
        class="truncate font-medium"
      >{{ title }}</NuxtLink>
      <span
        v-else
        class="truncate font-medium"
      >{{ title }}</span>
      <span class="shrink-0 text-xs text-muted-foreground">{{ merged }} of {{ total }} done</span>
    </div>
    <div
      role="meter"
      :aria-label="`${title}: ${merged} of ${total} subtasks done`"
      :aria-valuenow="merged"
      aria-valuemin="0"
      :aria-valuemax="total"
      class="mt-1.5 flex h-1.5 gap-0.5"
    >
      <span
        class="rounded-full bg-primary"
        :style="{ flex: merged }"
      />
      <span
        class="rounded-full bg-input"
        :style="{ flex: total - merged }"
      />
    </div>
    <EpicReviewLine
      v-if="epic"
      :epic="epic"
    />
  </div>
</template>
