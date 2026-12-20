<script setup lang="ts">
import { computed, ref } from 'vue'
import EvidenceGroup from './EvidenceGroup.vue'
import type { EvidenceGroupRounds, ReviewEvidence } from '../utils/evidenceRounds'
import { isImage } from '../utils/evidenceFile'

const props = defineProps<{ rounds: EvidenceGroupRounds }>()
const emit = defineEmits<{ open: [item: ReviewEvidence] }>()
const expanded = ref(false)
const fold = computed(() => props.rounds.earlier.length > 2)
const visible = computed(() => fold.value && !expanded.value ? props.rounds.earlier.slice(0, 1) : props.rounds.earlier)
const before = computed(() => props.rounds.current.some(isImage) ? visible.value.find(round => round.items.some(isImage)) : undefined)
</script>

<template>
  <div :class="before && 'grid gap-x-3 sm:grid-cols-2'">
    <div class="min-w-0">
      <p
        v-if="before"
        class="mt-2 text-xs font-medium"
      >
        After
      </p>
      <EvidenceGroup
        :evidence="rounds.current"
        :compare="!!before"
        @open="emit('open', $event)"
      />
    </div>
    <div
      v-for="round in visible"
      :key="round.items[0]!.runId"
      class="mt-2 min-w-0 text-muted-foreground"
      :class="before && round !== before && 'order-last col-span-full'"
    >
      <p class="text-xs font-medium">
        {{ round === before ? 'Before' : `Outdated · Round ${round.round + 1}` }}
      </p>
      <EvidenceGroup
        :evidence="round.items"
        :compare="round === before"
        @open="emit('open', $event)"
      />
    </div>
  </div>
  <button
    v-if="fold"
    type="button"
    class="tap-target mt-2 text-xs font-medium text-brand"
    :aria-expanded="expanded"
    @click="expanded = !expanded"
  >
    {{ expanded ? 'Hide older' : `Show ${rounds.earlier.length - 1} older` }}
  </button>
</template>
