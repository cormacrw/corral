<script setup lang="ts">
import type { LibrarySectionStatus } from '@corral/contracts'
import { LIBRARY_SECTION_STATUSES } from '@corral/contracts/client'
import { SECTION_STATUS } from '#layers/library/app/features/library/utils/library'

// How much of the Library is fact and how much is work in progress (D38):
// one bar of every section, by status, each segment labelled in the legend
const props = defineProps<{ statuses: Record<LibrarySectionStatus, number> }>()

const COLOR: Record<LibrarySectionStatus, string> = {
  established: 'var(--success)',
  in_progress: 'var(--warning)',
  proposed: 'var(--info)',
  superseded: 'var(--muted-foreground)'
}
const total = computed(() => LIBRARY_SECTION_STATUSES.reduce((sum, status) => sum + props.statuses[status], 0))
const segments = computed(() => LIBRARY_SECTION_STATUSES
  .map(status => ({ status, count: props.statuses[status], label: SECTION_STATUS[status].label, color: COLOR[status], share: total.value ? props.statuses[status] / total.value : 0 }))
  .filter(segment => segment.count > 0))
const percent = (share: number) => share >= 0.995 ? '100%' : share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`
</script>

<template>
  <div class="flex flex-col gap-3">
    <p
      v-if="!total"
      class="text-sm text-muted-foreground"
    >
      No sections yet.
    </p>
    <template v-else>
      <div
        class="flex h-3 w-full gap-0.5 overflow-hidden rounded-full"
        role="img"
        :aria-label="segments.map(s => `${s.count} ${s.label.toLowerCase()}`).join(', ')"
      >
        <AppTooltip
          v-for="segment in segments"
          :key="segment.status"
          :text="`${segment.label}: ${segment.count} section${segment.count === 1 ? '' : 's'} (${percent(segment.share)})`"
        >
          <div
            class="h-full min-w-1"
            :style="{ background: segment.color, flexGrow: segment.count }"
            :data-status="segment.status"
          />
        </AppTooltip>
      </div>
      <ChartLegend :items="segments.map(s => ({ label: s.label, color: s.color, value: `${s.count} · ${percent(s.share)}` }))" />
    </template>
  </div>
</template>
