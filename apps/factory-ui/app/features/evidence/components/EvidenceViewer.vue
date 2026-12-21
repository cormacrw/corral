<script setup lang="ts">
import { errorText } from '@corral/core'
import type { Evidence } from '@corral/contracts'
import { computed, nextTick, ref, watch } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { usePinchZoom } from '#layers/factory/app/features/evidence/composables/usePinchZoom'
import { widens } from '#layers/factory/app/features/evidence/utils/imageFit'
import { isImage, isPdf, isText, isVideo, kindLabel } from '#layers/factory/app/features/evidence/utils/evidenceFile'
import EvidenceBadge from './EvidenceBadge.vue'
import type { EvidenceState } from '../utils/evidenceRounds'
import { timeAgo } from '#layers/factory/app/utils/labels'

export type ViewerFile = Pick<Evidence, 'id' | 'fileName' | 'kind' | 'createdAt' | 'note' | 'url' | 'contentType'> & { state?: EvidenceState, round?: number }
const open = defineModel<ViewerFile | null>({ required: true })
// The files to flip through from the open one, with arrows, the arrow keys
// or a swipe. Without it, or when the open file isn't in it, there's one file.
// `captions`, by file ID, name what each file proves (its criterion): given
// one, it's in the strip under the file. Everything opens full-screen.
const props = defineProps<{ files?: ViewerFile[], captions?: Record<string, string> }>()
const caption = computed(() => open.value ? props.captions?.[open.value.id] ?? null : null)
const details = computed(() => open.value ? `${kindLabel(open.value.kind)} · ${timeAgo(open.value.createdAt)}${open.value.note ? ` · ${open.value.note}` : ''}` : '')
const index = computed(() => open.value ? (props.files ?? []).findIndex(f => f.id === open.value!.id) : -1)
const paging = computed(() => index.value !== -1 && props.files!.length > 1)
function step(by: -1 | 1) {
  if (!paging.value) return
  const files = props.files!
  open.value = files[(index.value + by + files.length) % files.length]!
}
useEventListener('keydown', (event: KeyboardEvent) => {
  if (!paging.value || event.defaultPrevented || (event.target instanceof Element && event.target.closest('input, textarea, select, video, [contenteditable]'))) return
  if (event.key === 'ArrowLeft') step(-1)
  else if (event.key === 'ArrowRight') step(1)
  else return
  event.preventDefault()
})
const image = computed(() => Boolean(open.value && isImage(open.value)))
// An image opens fitted: all of it on screen, no larger than its own size.
// One that leaves room at the sides, as a tall phone screenshot does, can go
// to the full width and scroll: a click with a mouse, a double tap on touch.
const frame = ref<HTMLElement | null>(null)
const img = ref<HTMLImageElement | null>(null)
const mode = ref<'fit' | 'width'>('fit')
const natural = ref<{ width: number, height: number } | null>(null)
const stage = ref({ width: 0, height: 0 })
function measure() {
  if (frame.value) stage.value = { width: frame.value.clientWidth, height: frame.value.clientHeight }
}
function onLoad() {
  if (img.value) natural.value = { width: img.value.naturalWidth, height: img.value.naturalHeight }
  measure()
}
useResizeObserver(frame, measure)
const canWiden = computed(() => image.value && natural.value !== null && widens(natural.value, stage.value))
// Going to full width keeps the part that was clicked on screen
function toggle(clientY?: number) {
  const el = frame.value
  if (!el) return
  if (mode.value === 'width') {
    mode.value = 'fit'
    el.scrollTop = 0
    return
  }
  if (!canWiden.value) return
  const rect = img.value?.getBoundingClientRect()
  const at = rect?.height && clientY !== undefined ? Math.min(Math.max((clientY - rect.top) / rect.height, 0), 1) : 0
  pinch.reset()
  mode.value = 'width'
  void nextTick(() => {
    el.scrollTop = at * el.scrollHeight - (at ? el.clientHeight / 2 : 0)
  })
}
// Swipe to the next file; pinch to zoom a fitted image. A double tap takes an
// image that can widen to full width and back, and zooms any other.
const pinch = usePinchZoom(frame, step, () => image.value, {
  canPinch: () => mode.value === 'fit',
  onDoubleTap: (touch) => {
    if (mode.value === 'fit' && !canWiden.value) return false
    toggle(touch.clientY)
    return true
  }
})
watch(() => open.value?.id, () => {
  pinch.reset()
  mode.value = 'fit'
  natural.value = null
  if (frame.value) frame.value.scrollTop = 0
})
// A tap also arrives as a click, which is the mouse's way to switch
let touchedAt = Number.NEGATIVE_INFINITY
function onTouchend() {
  touchedAt = Date.now()
}
function onClick(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  // The stage around the file is the backdrop
  if ('backdrop' in target.dataset) open.value = null
  else if (target === img.value && Date.now() - touchedAt > 700) toggle(event.clientY)
}
const text = ref<string | null>(null)
const textError = ref<string | null>(null)
watch(open, async (item, _prev, onCleanup) => {
  text.value = null
  textError.value = null
  if (!item?.url || !isText(item)) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const res = await fetch(item.url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!controller.signal.aborted && open.value?.id === item.id) text.value = await res.text()
  } catch (e) {
    if (!controller.signal.aborted && open.value?.id === item.id) textError.value = `Couldn't load the file: ${errorText(e)}`
  }
})
const arrows = [
  { by: -1, label: 'Previous file', icon: 'i-hugeicons-arrow-left-01' },
  { by: 1, label: 'Next file', icon: 'i-hugeicons-arrow-right-01' }
] as const
</script>

<template>
  <AppLightbox
    :open="open !== null"
    :title="open?.fileName ?? undefined"
    :description="details"
    @update:open="open = null"
  >
    <template #actions>
      <span
        v-if="paging"
        class="shrink-0 px-1 text-white/80 tabular-nums"
        aria-live="polite"
        data-testid="evidence-viewer-position"
      >{{ index + 1 }} of {{ files!.length }}</span>
      <button
        v-if="canWiden || mode === 'width'"
        type="button"
        class="flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-white/80 hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
        :aria-pressed="mode === 'width'"
        aria-label="Fit width"
        @click="toggle()"
      >
        <Icon
          :name="mode === 'width' ? 'i-hugeicons-minimize-screen' : 'i-hugeicons-arrow-horizontal'"
          class="size-5"
        />
        <span
          class="max-sm:hidden"
          aria-hidden="true"
        >{{ mode === 'width' ? 'Fit screen' : 'Fit width' }}</span>
      </button>
    </template>
    <div class="group/stage absolute inset-0">
      <div
        ref="frame"
        data-backdrop
        :data-fit="image ? mode : undefined"
        :class="['absolute inset-0 min-w-0', image
          ? (mode === 'width' ? 'touch-pan-y overflow-y-auto overscroll-contain' : 'flex touch-none items-center justify-center overflow-hidden')
          : 'flex flex-col items-center justify-center overflow-auto overscroll-contain p-3 max-sm:pb-16 sm:px-24']"
        data-testid="evidence-viewer-body"
        @click="onClick"
        @touchend.passive="onTouchend"
      >
        <img
          v-if="open && isImage(open)"
          ref="img"
          :key="open.id"
          :src="open.url ?? undefined"
          :alt="open.note || open.fileName || undefined"
          draggable="false"
          :style="pinch.style.value"
          :class="['select-none', mode === 'width'
            ? 'block h-auto w-full cursor-zoom-out'
            : ['max-h-full max-w-full object-contain', canWiden && 'cursor-zoom-in', !pinch.zoomed.value && 'transition-transform duration-150']]"
          @load="onLoad"
        >
        <template v-else-if="open && isVideo(open)">
          <video
            :src="open.url ?? undefined"
            controls
            playsinline
            class="max-h-[calc(100%-2rem)] max-w-full"
          />
          <a
            :href="open.url ?? undefined"
            :download="open.fileName ?? ''"
            class="mt-2 inline-block text-sm text-brand hover:underline"
          >Download</a>
        </template>
        <template v-else-if="open && isText(open)">
          <AppLoadError
            v-if="textError"
            :title="textError"
          />
          <UiSkeleton
            v-else-if="text === null"
            class="h-40 w-full max-w-4xl"
          />
          <pre
            v-else
            class="max-h-full w-full max-w-4xl overflow-auto overscroll-contain rounded-md border border-border bg-background p-3 font-mono text-xs/5 whitespace-pre-wrap text-foreground"
          >{{ text }}</pre>
        </template>
        <iframe
          v-else-if="open && isPdf(open)"
          :src="open.url ?? undefined"
          :title="open.fileName ?? undefined"
          class="size-full max-w-5xl rounded-md border border-border bg-white"
        />
        <p
          v-else-if="open"
          class="text-sm text-white/70"
        >
          This file can't be previewed.
          <a
            :href="open.url ?? undefined"
            :download="open.fileName ?? ''"
            class="text-brand hover:underline"
          >Download</a>
        </p>
      </div>
      <!-- 48px to hit on a phone, 64px on desktop, where they show on hover or focus -->
      <template v-if="paging">
        <button
          v-for="arrow in arrows"
          :key="arrow.label"
          type="button"
          :aria-label="arrow.label"
          :class="['absolute flex size-12 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/25 transition-opacity hover:bg-black/80 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none sm:size-16 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/stage:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100',
                   arrow.by === -1 ? 'left-2 sm:left-4' : 'right-2 sm:right-4',
                   image ? 'top-1/2 -translate-y-1/2' : 'max-sm:bottom-2 sm:top-1/2 sm:-translate-y-1/2']"
          @click="step(arrow.by)"
        >
          <Icon
            :name="arrow.icon"
            class="size-6 sm:size-8"
          />
        </button>
      </template>
    </div>
    <template #footer>
      <p
        v-if="caption || open?.state"
        class="font-medium text-white"
        data-testid="evidence-viewer-caption"
      >
        <EvidenceBadge
          v-if="open"
          :item="open"
        />
        {{ caption }}
      </p>
      <p class="truncate text-xs text-white/60">
        {{ details }}
      </p>
    </template>
  </AppLightbox>
</template>
