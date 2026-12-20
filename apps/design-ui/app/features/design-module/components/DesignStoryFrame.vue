<script setup lang="ts">
import type { CatalogStory } from '#layers/design/app/queries/types'

// One story, rendered by the project's catalog viewer (D41). The bundle is
// untrusted, so it only ever runs in this iframe: allow-scripts without
// allow-same-origin, as D20's prototypes do (DesignPreview). `src` is the
// story's viewer path under the catalog's or the session's preview address.
const props = defineProps<{ src: string, componentId: string, story: CatalogStory, stale?: string | null }>()
const prototype = import.meta.prototype
</script>

<template>
  <div
    class="relative flex min-h-56 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background"
    data-testid="design-story-frame"
  >
    <div
      v-if="stale"
      class="flex items-center gap-2 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
      role="status"
    >
      <Icon
        name="i-hugeicons-loading-03"
        class="size-3.5 animate-spin motion-reduce:animate-none"
      />
      {{ stale }}
    </div>
    <div class="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px] p-6">
      <DesignStoryStage
        v-if="prototype"
        :component-id="props.componentId"
        :story="props.story"
      />
      <iframe
        v-else
        :src="props.src"
        :title="props.story.title"
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        class="size-full border-0"
      />
    </div>
  </div>
</template>
