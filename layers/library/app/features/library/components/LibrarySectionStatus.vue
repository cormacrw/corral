<script setup lang="ts">
import type { LibrarySectionStatus } from '@corral/contracts'
import { SECTION_STATUS } from '#layers/library/app/features/library/utils/library'
import { TONE_CLASSES } from '#layers/ui/app/lib/tone'

// A section's status (D38), with what it means on hover. An established
// section on its own reads as a verified mark rather than a badge
const props = defineProps<{ status: LibrarySectionStatus, count?: number }>()
const meta = computed(() => SECTION_STATUS[props.status])
const verified = computed(() => props.status === 'established' && props.count === undefined)
</script>

<template>
  <AppTooltip :text="verified ? 'Verified in the codebase' : meta.hint">
    <span
      v-if="verified"
      :class="['inline-flex size-5 shrink-0 items-center justify-center rounded-full', TONE_CLASSES.success.soft]"
      role="img"
      aria-label="Verified in the codebase"
      :data-status="status"
    >
      <Icon
        name="i-hugeicons-tick-02"
        class="size-3"
      />
    </span>
    <AppBadge
      v-else
      :label="count === undefined ? meta.label : `${count} ${meta.label.toLowerCase()}`"
      :color="meta.tone"
      variant="soft"
      size="sm"
      :data-status="status"
    />
  </AppTooltip>
</template>
