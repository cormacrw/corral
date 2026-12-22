<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import { errorText } from '@corral/core'
import { startDesignSession } from '#layers/design/app/queries/design'
import { designSessionPath } from '#layers/design/app/utils/design-routes'

// Start a session (D41): the first message to a designer, on a component or
// on a project with no components yet. Sending it creates the session and
// opens it; nothing is created until then.
const props = defineProps<{ project: string, componentId: string | null, title: string }>()
const open = defineModel<boolean>('open', { default: false })
const text = ref('')
const toast = useToast()
const start = useMutation(startDesignSession)

async function send(message: string) {
  try {
    const session = await start.mutateAsync({ project: props.project, componentId: props.componentId, message })
    open.value = false
    text.value = ''
    await navigateTo(designSessionPath(session.id))
    return true
  } catch (error) {
    toast.add({ title: 'Could not start the session', description: errorText(error), color: 'error' })
    return false
  }
}
</script>

<template>
  <AppModal
    v-model:open="open"
    :title="props.title"
    description="Tell the designer what to change or add. It works on its own branch, and the preview updates after each turn."
  >
    <template #body>
      <PromptComposer
        v-model="text"
        placeholder="Describe the change…"
        :busy="start.isPending.value"
        :rows="4"
        submit-label="Start the session"
        data-testid="design-new-session-composer"
        @submit="send"
      />
    </template>
  </AppModal>
</template>
