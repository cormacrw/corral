<script setup lang="ts">
import { errorText } from '@corral/core'
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { renderMermaid } from '#layers/factory/app/utils/mermaid'

// An agent's ```mermaid block, drawn (D39). Until it's drawn, and if it can't
// be, the source shows as a code block; a failure adds mermaid's error.
const props = defineProps<{ source: string }>()
const colorMode = useColorMode()
const svg = shallowRef<string | null>(null)
const error = shallowRef<string | null>(null)

let latest = 0
async function draw() {
  const run = ++latest
  try {
    const out = await renderMermaid(props.source, colorMode.value === 'dark', () => run !== latest)
    if (run !== latest) return
    svg.value = out
    error.value = null
  } catch (e) {
    if (run !== latest) return
    svg.value = null
    error.value = errorText(e)
  }
}

onBeforeUnmount(() => {
  latest++
})

// Mermaid needs the DOM, so it draws only once mounted
onMounted(() => watch([() => props.source, () => colorMode.value], draw, { immediate: true }))
</script>

<template>
  <div
    v-if="svg"
    class="max-w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-md border border-border/60 p-3"
    data-testid="rich-diagram"
  >
    <!-- The one innerHTML in agent output: mermaid's securityLevel 'strict' sanitises the SVG it returns -->
    <!-- eslint-disable vue/no-v-html -->
    <div
      class="mx-auto w-max"
      v-html="svg"
    />
    <!-- eslint-enable vue/no-v-html -->
  </div>
  <div
    v-else
    class="flex flex-col gap-1"
  >
    <pre class="overflow-x-auto overscroll-x-contain rounded-md border border-border/60 bg-muted/50 px-3 py-2 font-mono text-xs/5 wrap-normal whitespace-pre"><code>{{ source }}</code></pre>
    <p
      v-if="error"
      role="alert"
      class="line-clamp-3 text-xs text-muted-foreground"
    >
      Couldn't draw this diagram: {{ error }}
    </p>
  </div>
</template>
