<script setup lang="ts">
import { computed, shallowRef, toRaw } from 'vue'
import type { PatchTaskInput, Task } from '@corral/contracts'
import { wantsEdit } from '#layers/factory/app/features/tasks/utils/taskDetail'

type Doc = { type: 'doc', content?: { type: string, content?: unknown[] }[] }

// Editable ProseMirror rich-text field on a task: used for both Description
// (always open) and Implementation plan (collapsible, absent until added).
const props = withDefaults(defineProps<{
  task: Task
  field: 'description' | 'implementationPlan'
  label: string
  slug: string
  readonly: boolean
  collapsible?: boolean
  addLabel?: string
  sentTo?: string | null
  save: (input: PatchTaskInput) => Promise<boolean>
}>(), { collapsible: false, addLabel: undefined, sentTo: null })

const open = shallowRef(!props.collapsible)
const editing = shallowRef(false)
// Shallow ref avoids recursively proxying the ProseMirror JSON tree on every keystroke
const draft = shallowRef<Doc>({ type: 'doc', content: [] })
const uploadingImages = shallowRef(0)

const doc = computed(() => props.task[props.field] as Doc | null)
const hasContent = computed(() => Boolean(doc.value?.content?.some(node => node.type !== 'paragraph' || node.content?.length)))

function startEdit() {
  draft.value = structuredClone(toRaw(doc.value ?? { type: 'doc', content: [] }))
  open.value = true
  editing.value = true
}
function onClick(event: MouseEvent) {
  if (wantsEdit(event)) startEdit()
}
async function saveDoc() {
  // Enter at the end leaves empty paragraphs behind
  const content = [...(draft.value.content ?? [])]
  while (content.length > 0 && content.at(-1)!.type === 'paragraph' && !content.at(-1)!.content?.length) content.pop()
  const next = props.collapsible && !content.length ? null : { ...draft.value, content } as { type: 'doc' }
  if (await props.save({ [props.field]: next } as PatchTaskInput)) editing.value = false
}
</script>

<template>
  <section
    v-if="!collapsible || hasContent || editing"
    :aria-label="collapsible ? label : undefined"
  >
    <AppButton
      v-if="collapsible"
      :label="label"
      :icon="open ? 'i-hugeicons-arrow-down-01' : 'i-hugeicons-arrow-right-01'"
      variant="link"
      color="neutral"
      size="xs"
      class="mb-1 px-0 text-xs font-medium text-muted-foreground"
      :aria-expanded="open"
      @click="open = !open"
    />
    <h3
      v-else
      class="mb-1 text-xs font-medium text-muted-foreground"
    >
      {{ label }}
    </h3>
    <template v-if="open && editing">
      <AsyncTaskDescription
        v-model:doc="draft"
        v-model:uploading="uploadingImages"
        :slug="slug"
        @cancel="editing = false"
      />
      <div class="mt-2 flex justify-end gap-2">
        <AppButton
          label="Cancel"
          variant="outline"
          color="neutral"
          size="sm"
          @click="editing = false"
        />
        <AppButton
          :label="uploadingImages > 0 ? 'Uploading…' : 'Save'"
          size="sm"
          :disabled="uploadingImages > 0"
          @click="saveDoc"
        />
      </div>
    </template>
    <!-- Click anywhere on the text to edit it; links still open -->
    <div
      v-else-if="open"
      :role="readonly ? undefined : 'button'"
      :tabindex="readonly ? undefined : 0"
      :aria-label="readonly ? undefined : `Edit ${label.toLowerCase()}`"
      :class="['-mx-2 rounded-md px-2 py-1', !readonly && 'cursor-text hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none']"
      @click="!readonly && onClick($event)"
      @keydown.enter.self.prevent="!readonly && startEdit()"
      @keydown.space.self.prevent="!readonly && startEdit()"
    >
      <RichTextText
        :doc="doc"
        class="text-sm"
      />
    </div>
    <p
      v-if="sentTo"
      class="mt-1 text-xs text-muted-foreground"
    >
      Changes and comments are sent to {{ sentTo }}.
    </p>
  </section>
  <AppButton
    v-else-if="!readonly && addLabel"
    :label="addLabel"
    icon="i-hugeicons-add-01"
    variant="link"
    color="neutral"
    size="xs"
    class="self-start px-0 text-muted-foreground"
    @click="startEdit"
  />
</template>
