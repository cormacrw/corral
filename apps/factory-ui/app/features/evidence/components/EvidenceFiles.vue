<script setup lang="ts">
import type { ReviewEvidence } from '../utils/evidenceRounds'
import EvidenceBadge from './EvidenceBadge.vue'
import { isImage, isVideo, kindLabel } from '#layers/factory/app/features/evidence/utils/evidenceFile'

defineProps<{ evidence: ReviewEvidence[], compare?: boolean | undefined }>()
const emit = defineEmits<{ open: [item: ReviewEvidence] }>()
</script>

<template>
  <div class="mt-2 flex flex-wrap gap-2">
    <button
      v-for="item in evidence"
      :key="item.id"
      type="button"
      class="tap-target flex min-w-0 gap-2 rounded-md border border-border p-1.5 text-start text-xs hover:bg-muted"
      :class="[compare && isImage(item) ? 'w-full flex-col' : 'items-center', !compare && (item.state ? 'max-w-72' : 'max-w-56'), item.state === 'outdated' && 'bg-muted/50']"
      @click="emit('open', item)"
    >
      <img
        v-if="isImage(item)"
        :src="item.url ?? undefined"
        :alt="item.note || item.fileName || undefined"
        loading="lazy"
        class="shrink-0 rounded"
        :class="[compare ? 'aspect-video w-full object-contain' : 'size-12 object-cover', item.state === 'outdated' && 'opacity-75']"
      >
      <Icon
        v-else
        :name="isVideo(item) ? 'i-hugeicons-video-01' : 'i-hugeicons-file-01'"
        class="size-6 shrink-0 text-muted-foreground"
      />
      <span class="min-w-0">
        <EvidenceBadge :item="item" />
        <span class="block truncate font-medium">{{ item.fileName }}</span>
        <span class="block truncate text-muted-foreground">{{ kindLabel(item.kind) }}<template v-if="item.state !== 'outdated'"> · round {{ item.round + 1 }}</template></span>
      </span>
    </button>
  </div>
</template>
