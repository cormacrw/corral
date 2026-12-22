<script setup lang="ts">
import type { CatalogStory } from '@corral/contracts'

// One story, rendered by the project's own catalog viewer (D41). The bundle
// is untrusted, so it only ever runs in this iframe: allow-scripts without
// allow-same-origin, as D20's DesignPreview does, so it gets an opaque origin
// and can't read Corral's cookies or call its API. `src` is the story's
// viewer path under the catalog bundle. The static prototype has no bundle
// and is itself shown with frame-src 'none', so it shows the story's props.
const props = defineProps<{ src: string, story: CatalogStory }>()
const prototype = import.meta.prototype
</script>

<template>
  <div
    class="flex min-h-56 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background"
    data-testid="design-story-frame"
  >
    <!-- A note on the frame, such as which turn a session's preview still shows -->
    <slot name="strip" />
    <div
      v-if="prototype"
      class="flex min-h-56 flex-1 items-center justify-center bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px] p-6 text-sm text-muted-foreground"
    >
      {{ props.story.title }}
    </div>
    <iframe
      v-else
      :key="props.src"
      :src="props.src"
      :title="props.story.title"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      class="min-h-56 w-full flex-1 border-0 bg-white"
      data-testid="design-story-iframe"
    />
  </div>
</template>
