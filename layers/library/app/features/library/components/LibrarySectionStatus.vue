<script setup lang="ts">
import type { LibrarySectionStatus } from '@corral/contracts'
import { SECTION_STATUS } from '#layers/library/app/features/library/utils/library'

// A section's status (D38), with what it means on hover
const props = defineProps<{ status: LibrarySectionStatus, count?: number }>()
const meta = computed(() => SECTION_STATUS[props.status])
</script>

<template>
  <AppTooltip :text="meta.hint">
    <AppBadge
      :label="count === undefined ? meta.label : `${count} ${meta.label.toLowerCase()}`"
      :color="meta.tone"
      variant="soft"
      size="sm"
      :data-status="status"
    />
  </AppTooltip>
</template>
