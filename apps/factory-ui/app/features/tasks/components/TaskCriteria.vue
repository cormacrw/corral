<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Delivery, PatchTaskInput, Task } from '@corral/contracts'
import { deliversCode } from '@corral/core'
import CriterionMetIcon from '#layers/factory/app/features/evidence/components/CriterionMetIcon.vue'
import { wantsEdit } from '#layers/factory/app/features/tasks/utils/taskDetail'

const props = defineProps<{ task: Task, delivery: Delivery | null, readonly: boolean, save: (input: PatchTaskInput) => Promise<boolean> }>()

const open = ref(false)
const newCriterion = ref('')
const editingCriterion = ref<string | null>(null)
const metCount = computed(() => props.task.acceptanceCriteria.filter(c => c.met).length)
const note = computed(() => {
  if (!props.task.acceptanceCriteria.some(c => c.checkedByHuman)) return 'The reviewer marks criteria met from evidence.'
  return props.delivery?.reviewMode === 'parent' && !props.task.pr && deliversCode(props.task.type)
    ? 'The reviewer checks other criteria from evidence. Human checks are completed on the task\'s review, once every subtask is ready.'
    : 'The reviewer checks other criteria from evidence. Human checks are completed in the Inbox.'
})

// The list as the server takes it, without what the reviewer set
const criteria = () => props.task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text, checkedByHuman: c.checkedByHuman }))
const toggleHuman = (id: string, checked: boolean) => props.save({ acceptanceCriteria: criteria().map(c => c.id === id ? { ...c, checkedByHuman: checked } : c) })
const saveCriterion = (id: string, text: string) => props.save({ acceptanceCriteria: criteria().map(c => c.id === id ? { ...c, text } : c).filter(c => c.text.trim()) })
const removeCriterion = (id: string) => props.save({ acceptanceCriteria: criteria().filter(c => c.id !== id) })
async function addCriterion() {
  const text = newCriterion.value.trim()
  if (text && await props.save({ acceptanceCriteria: [...criteria(), { text }] })) newCriterion.value = ''
}
</script>

<template>
  <section aria-label="Acceptance criteria">
    <TaskSectionToggle
      v-model="open"
      :label="`Acceptance criteria · ${metCount} of ${task.acceptanceCriteria.length} met`"
    />
    <template v-if="open">
      <ul class="flex flex-col gap-1">
        <li
          v-for="criterion in task.acceptanceCriteria"
          :key="criterion.id"
          class="flex items-start gap-2 text-sm"
        >
          <CriterionMetIcon
            :met="criterion.met"
            class="mt-1"
          />
          <div class="min-w-0 flex-1">
            <div
              v-if="readonly || editingCriterion !== criterion.id"
              :role="readonly ? undefined : 'button'"
              :tabindex="readonly ? undefined : 0"
              :aria-label="readonly ? undefined : `Edit criterion: ${criterion.text}`"
              class="rounded px-1 py-0.5 hover:bg-muted"
              @click="!readonly && wantsEdit($event) && (editingCriterion = criterion.id)"
              @keydown.enter.self.prevent="!readonly && (editingCriterion = criterion.id)"
            >
              <MarkdownText :text="criterion.text" />
            </div>
            <AppTextarea
              v-else
              :model-value="criterion.text"
              autofocus
              autoresize
              :rows="1"
              variant="none"
              class="min-h-0 w-full px-1 py-0 text-sm/6 hover:bg-muted focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-primary md:text-sm/6"
              :aria-label="`Criterion: ${criterion.text}`"
              @change="saveCriterion(criterion.id, ($event.target as HTMLTextAreaElement).value)"
              @blur="editingCriterion = null"
            />
            <label class="mt-1 flex items-center gap-1 px-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                :checked="criterion.checkedByHuman"
                :disabled="readonly"
                @change="toggleHuman(criterion.id, ($event.target as HTMLInputElement).checked)"
              >
              Checked by a human
              <span
                v-if="criterion.confirmedByHuman"
                class="text-success"
                data-testid="criterion-confirmed"
              >· Checked by you</span>
            </label>
          </div>
          <AppButton
            v-if="!readonly"
            icon="i-hugeicons-cancel-01"
            size="xs"
            variant="ghost"
            color="neutral"
            class="tap-target"
            aria-label="Remove criterion"
            @click="removeCriterion(criterion.id)"
          />
        </li>
      </ul>
      <form
        v-if="!readonly"
        class="mt-2 flex gap-2"
        @submit.prevent="addCriterion"
      >
        <AppInput
          v-model="newCriterion"
          placeholder="Add criterion"
          size="sm"
          class="flex-1"
        />
        <AppButton
          type="submit"
          label="Add"
          size="sm"
          variant="outline"
          color="neutral"
          :disabled="!newCriterion.trim()"
        />
      </form>
      <p class="mt-1 text-xs text-muted-foreground">
        {{ note }}
      </p>
    </template>
  </section>
</template>
