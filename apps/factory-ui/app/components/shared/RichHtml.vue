<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import { HTML_HEIGHT, HTML_PREVIEW_SANDBOX, htmlPreviewDocument, htmlPreviewHeight } from '#layers/factory/app/utils/html-preview'

// An agent's ```html block, shown live (D39): a mockup or wireframe in a frame
// that can't reach the app. The sandbox is allow-scripts and nothing else, so
// the frame's origin is opaque (no cookies, no /api, no parent document), it
// can't navigate the page, open windows or submit forms, and its policy stops
// it loading anything (utils/html-preview). Nothing of the app's theme goes
// in; the agent writes its own styles.
const props = defineProps<{ source: string }>()
const frame = useTemplateRef<HTMLIFrameElement>('frame')
const height = shallowRef<number>(HTML_HEIGHT.fallback)
const showSource = shallowRef(false)
const larger = shallowRef(false)
const largerOpen = shallowRef(false)
const srcdoc = computed(() => htmlPreviewDocument(props.source))
const largerSrcdoc = computed(() => htmlPreviewDocument(props.source, false))

// Only this block's own frame sets its height: any window can post a message
function onMessage(event: MessageEvent) {
  if (!frame.value || event.source !== frame.value.contentWindow) return
  const next = htmlPreviewHeight(event.data)
  if (next !== null) height.value = next
}
onMounted(() => window.addEventListener('message', onMessage))
onBeforeUnmount(() => window.removeEventListener('message', onMessage))

function openLarger() {
  larger.value = true
  largerOpen.value = true
}
</script>

<template>
  <figure
    class="flex max-w-full min-w-0 flex-col overflow-hidden rounded-md border border-border bg-card"
    data-testid="rich-html"
  >
    <figcaption class="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
      <span>Preview</span>
      <span class="flex shrink-0 items-center gap-3">
        <button
          type="button"
          class="hover:text-foreground"
          :aria-pressed="showSource"
          data-testid="rich-html-source-toggle"
          @click="showSource = !showSource"
        >
          {{ showSource ? 'Show preview' : 'Show source' }}
        </button>
        <button
          type="button"
          class="hover:text-foreground"
          data-testid="rich-html-larger"
          @click="openLarger"
        >
          Open larger
        </button>
      </span>
    </figcaption>
    <pre
      v-if="showSource"
      class="max-h-[800px] overflow-auto overscroll-x-contain px-3 py-2 font-mono text-xs/5 wrap-normal whitespace-pre"
    ><code>{{ source }}</code></pre>
    <!-- Never add allow-same-origin, allow-top-navigation, allow-popups or allow-forms -->
    <iframe
      v-else
      ref="frame"
      :sandbox="HTML_PREVIEW_SANDBOX"
      :srcdoc="srcdoc"
      title="HTML preview"
      referrerpolicy="no-referrer"
      loading="lazy"
      class="block w-full border-0 bg-white"
      :style="{ height: `${height}px` }"
    />
    <AppModal
      v-if="larger"
      v-model:open="largerOpen"
      title="Preview"
      content-class="sm:max-w-[min(1280px,calc(100vw-2rem))]"
      @after:leave="larger = false"
    >
      <template #body>
        <iframe
          :sandbox="HTML_PREVIEW_SANDBOX"
          :srcdoc="largerSrcdoc"
          title="HTML preview, larger"
          referrerpolicy="no-referrer"
          class="block h-[80vh] w-full rounded-md border border-border bg-white"
          data-testid="rich-html-larger-frame"
        />
      </template>
    </AppModal>
  </figure>
</template>
