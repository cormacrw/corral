<script setup lang="ts">
import type { EvidenceKind } from '@corral/core'
import { computed } from 'vue'
import type { ReviewEvidence } from '../utils/evidenceRounds'
import { isImage } from '../utils/evidenceFile'
import EvidenceBadge from './EvidenceBadge.vue'
import EvidenceFiles from '#layers/factory/app/features/evidence/components/EvidenceFiles.vue'

const props = defineProps<{ evidence: ReviewEvidence[], compare?: boolean | undefined }>()
const emit = defineEmits<{ open: [item: ReviewEvidence] }>()
// What a person looks at; every other file kind is an artifact
const HUMAN_KINDS: readonly EvidenceKind[] = ['screenshot', 'video', 'request']
const human = computed(() => {
  const items = props.evidence.filter(e => HUMAN_KINDS.includes(e.kind))
  return props.compare ? items.sort((a, b) => Number(isImage(b)) - Number(isImage(a))) : items
})
const notes = computed(() => props.evidence.filter(e => e.kind === 'note'))
const artifacts = computed(() => props.evidence.filter(e => e.kind !== 'note' && !HUMAN_KINDS.includes(e.kind)))
// Each group is one submission or a single outdated round.
const artifact = computed(() => artifacts.value[0])
</script>

<template>
  <EvidenceFiles
    v-if="human.length"
    :evidence="human"
    :compare="compare"
    @open="emit('open', $event)"
  />
  <div
    v-for="item in notes"
    :key="item.id"
    class="mt-2 rounded-md border border-border bg-muted/50 p-2 text-xs"
  >
    <p class="mb-1 text-muted-foreground">
      <EvidenceBadge :item="item" />
      Note<template v-if="item.state !== 'outdated'">
        · round {{ item.round + 1 }}
      </template>
    </p>
    <MarkdownText :text="item.note" />
  </div>
  <p
    v-if="props.evidence.length === 0"
    class="mt-2 text-xs text-muted-foreground/70"
  >
    No evidence attached.
  </p>
  <details
    v-if="artifact"
    :key="artifact.runId"
    class="mt-2"
  >
    <summary class="tap-target flex cursor-pointer flex-wrap items-center gap-1.5 rounded-md text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-primary">
      <span>Agent artifacts ({{ artifacts.length }})</span>
      <EvidenceBadge :item="artifact" />
      <span v-if="artifact.state && artifact.state !== 'outdated'">Round {{ artifact.round + 1 }}</span>
    </summary>
    <EvidenceFiles
      :evidence="artifacts"
      @open="emit('open', $event)"
    />
  </details>
</template>
