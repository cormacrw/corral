<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import { errorText } from '@corral/core'
import { startDesignSession } from '#layers/design/app/queries/design'
import { designSessionPath } from '#layers/design/app/utils/design-routes'

// Starts a session with a designer on a project, about one component when
// opened from it. The first message is the first turn.
const props = defineProps<{ project: string, component: string | null, componentTitle?: string, label: string }>()
const open = ref(false)
const text = ref('')
const error = ref<string | null>(null)
const start = useMutation(startDesignSession)
async function submit(message: string) {
  error.value = null
  try {
    const session = await start.mutateAsync({ project: props.project, componentId: props.component, message })
    open.value = false
    await navigateTo(designSessionPath(session.id))
    return true
  } catch (e) {
    error.value = errorText(e)
    return false
  }
}
</script>

<template>
  <AppButton
    :label="label"
    icon="i-hugeicons-magic-wand-01"
    data-testid="design-new-session"
    @click="open = true"
  />
  <AppModal
    v-model:open="open"
    title="Start a session"
    :description="componentTitle ? `Tell the designer what to change about ${componentTitle}. It works on its own branch; nothing reaches the project until you send it to Factory.` : 'Tell the designer what to make. It works on its own branch; nothing reaches the project until you send it to Factory.'"
    content-class="sm:max-w-lg"
  >
    <template #body>
      <PromptComposer
        v-model="text"
        placeholder="What should change?"
        :busy="start.isPending.value"
        submit-label="Start"
        @submit="submit"
      />
      <p
        v-if="error"
        role="alert"
        class="text-sm text-destructive"
      >
        {{ error }}
      </p>
    </template>
  </AppModal>
</template>
