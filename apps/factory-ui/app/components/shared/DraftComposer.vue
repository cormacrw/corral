<script setup lang="ts">
import { computed, type Ref } from 'vue'

// A PromptComposer whose text stays with a large parent that doesn't read it
// while rendering, so a keystroke re-renders this and not the parent.
const props = defineProps<{ draft: { text: Ref<string> } }>()
const text = computed({
  get: () => props.draft.text.value,
  set: (value: string) => {
    const target = props.draft.text
    target.value = value
  }
})
</script>

<template>
  <PromptComposer v-model="text" />
</template>
