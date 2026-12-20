<script setup lang="ts">
import type { DesignTurn } from '#layers/design/app/queries/types'

// Under each designer turn: what happened to the preview. In v1 the catalog
// is rebuilt after every turn (D41); a failed build keeps the last good one.
const props = defineProps<{ turn: DesignTurn, showing: boolean, previewTurn: number | null }>()
const emit = defineEmits<{ fix: [] }>()
const stories = computed(() => props.turn.touched.length)
</script>

<template>
  <div
    v-if="turn.build?.status === 'building'"
    class="ms-8 flex items-center gap-2 text-xs text-muted-foreground"
    role="status"
    data-testid="design-turn-rebuilding"
  >
    <Icon
      name="i-hugeicons-loading-03"
      class="size-3.5 animate-spin text-brand motion-reduce:animate-none"
    />
    Rebuilding the preview from <span class="font-mono">{{ turn.commit }}</span>…
  </div>
  <div
    v-else-if="turn.build?.status === 'succeeded'"
    class="ms-8 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
    data-testid="design-turn-built"
  >
    <Icon
      name="i-hugeicons-checkmark-circle-02"
      class="size-3.5 text-success"
    />
    <span>Preview rebuilt · <span class="font-mono">{{ turn.commit }}</span> · {{ turn.build.seconds }}s · {{ stories }} {{ stories === 1 ? 'story' : 'stories' }} changed</span>
    <AppBadge
      v-if="showing"
      label="In the preview"
      color="neutral"
      variant="subtle"
      size="sm"
    />
  </div>
  <div
    v-else-if="turn.build?.status === 'failed'"
    class="ms-8 flex flex-col gap-2"
    data-testid="design-turn-build-failed"
  >
    <AppAlert
      color="error"
      variant="subtle"
      icon="i-hugeicons-alert-circle"
      title="The preview didn't rebuild"
      :description="`${turn.build.error ?? ''} ${previewTurn ? `The preview still shows turn ${previewTurn}.` : 'There is no preview yet.'} The changes are on the branch at ${turn.commit}.`"
      :actions="[{ label: 'Ask for a fix', icon: 'i-hugeicons-wrench-01', onClick: () => emit('fix') }]"
    />
    <DesignBuildLog
      v-if="turn.build.log"
      :log="turn.build.log"
    />
  </div>
</template>
