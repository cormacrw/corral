<script setup lang="ts">
import EvidenceBadge from '#layers/factory/app/features/evidence/components/EvidenceBadge.vue'
import type { ReviewEvidence } from '#layers/factory/app/features/evidence/utils/evidenceRounds'
import { onBeforeUnmount, ref, watch } from 'vue'
import AppCarousel from '#layers/ui/app/components/app/AppCarousel.vue'

// Screenshots one at a time, large, each opening in the viewer. `current` is
// the file open in the viewer: flipping there moves the carousel along, so it
// shows the last one viewed on closing.
const props = defineProps<{ shots: { evidence: ReviewEvidence, caption: string | null }[], current?: string | null }>()
defineEmits<{ open: [evidence: ReviewEvidence] }>()
const carousel = ref<{ scrollTo: (i: number, smooth?: boolean) => void, focusSlide: (i: number) => void } | null>(null)
// The slide the viewer closed on. Closing gives focus back to the slide that
// opened it, which would scroll back there, so focus moves on to this one.
// The dialog gives focus back once it has animated out.
let closedOn = -1
let clearTimer: ReturnType<typeof setTimeout> | null = null
function clearClosedTimer() {
  if (!clearTimer) return
  clearTimeout(clearTimer)
  clearTimer = null
}
watch(() => props.current, (id, previous) => {
  const i = props.shots.findIndex(s => s.evidence.id === id)
  if (i !== -1) carousel.value?.scrollTo(i, false)
  if (!id && previous) {
    closedOn = props.shots.findIndex(s => s.evidence.id === previous)
    // Focus may go back to a file outside the carousel instead
    clearClosedTimer()
    clearTimer = setTimeout(() => {
      closedOn = -1
      clearTimer = null
    }, 1000)
  }
})
onBeforeUnmount(clearClosedTimer)
function onFocusin(event: FocusEvent) {
  clearClosedTimer()
  const i = closedOn
  closedOn = -1
  if (i === -1 || (event.currentTarget as HTMLElement).children[i] === event.target) return
  carousel.value?.focusSlide(i)
}
</script>

<template>
  <AppCarousel
    ref="carousel"
    label="Screenshots"
    @focusin="onFocusin"
  >
    <button
      v-for="{ evidence, caption } in shots"
      :key="evidence.id"
      type="button"
      class="relative w-full min-w-0 shrink-0 snap-start overflow-hidden rounded-md border border-border text-start hover:border-input focus-visible:border-primary focus-visible:outline-none"
      :aria-label="`Open ${evidence.fileName}`"
      :aria-describedby="evidence.state ? `state-${evidence.id}` : undefined"
      @click="$emit('open', evidence)"
    >
      <span
        v-if="evidence.state"
        :id="`state-${evidence.id}`"
        class="absolute start-2 top-2 rounded-full bg-background shadow-sm"
      >
        <EvidenceBadge :item="evidence" />
      </span>
      <img
        :src="evidence.url ?? undefined"
        :alt="evidence.note || evidence.fileName || ''"
        class="aspect-video w-full bg-muted/50 object-contain"
      >
      <span
        class="block border-t border-border px-3 py-2 text-xs text-muted-foreground"
        :title="caption ?? undefined"
      >
        <span class="line-clamp-2">{{ caption }}</span>
      </span>
    </button>
  </AppCarousel>
</template>
