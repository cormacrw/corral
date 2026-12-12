<script setup lang="ts">
import { errorText } from '@corral/core'
import { deliveryPath } from '#layers/factory/app/utils/routes'
import type { Delivery } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { setDeliveryDependencies } from '#layers/factory/app/queries/deliveries'

// The deliveries this one waits on, which can be edited, and those waiting on it
const props = defineProps<{
  parentId: string
  dependsOn: string[]
  prerequisites: Delivery[]
  blocked: Delivery[]
  choices: { label: string, value: string }[]
}>()
const dependencies = useMutation(setDeliveryDependencies)
const selected = ref('')
const saving = ref(false)
const error = ref<string | null>(null)

async function setDependencies(ids: string[]) {
  if (saving.value) return
  saving.value = true
  error.value = null
  try {
    await dependencies.mutateAsync({ id: props.parentId, dependsOn: ids })
    selected.value = ''
  } catch (e) {
    error.value = errorText(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="space-y-3">
    <h3 class="text-sm font-medium">
      Depends on
    </h3>
    <p
      v-if="!prerequisites.length"
      class="text-sm text-muted-foreground"
    >
      No dependencies.
    </p>
    <div
      v-for="item in prerequisites"
      :key="item.id"
      class="flex items-center gap-2"
    >
      <NuxtLink
        :to="deliveryPath(item.id)"
        class="min-w-0 flex-1 text-sm text-brand hover:underline"
      >
        {{ item.title }} · {{ item.mergedCount }}/{{ item.taskCount }} done
      </NuxtLink>
      <AppButton
        icon="i-hugeicons-cancel-01"
        color="neutral"
        variant="ghost"
        :aria-label="`Remove dependency on ${item.title}`"
        :disabled="saving"
        @click="setDependencies(dependsOn.filter(id => id !== item.id))"
      />
    </div>
    <div class="flex gap-2">
      <AppSelect
        v-model="selected"
        :items="choices"
        placeholder="Choose a task"
        aria-label="Dependency task"
        class="min-w-0 flex-1"
        :disabled="saving"
      />
      <AppButton
        label="Add"
        :disabled="!selected || saving"
        @click="setDependencies([...dependsOn, selected])"
      />
    </div>
    <AppAlert
      v-if="error"
      color="error"
      :title="error"
    />
    <h3 class="text-sm font-medium">
      Blocks
    </h3>
    <p
      v-if="!blocked.length"
      class="text-sm text-muted-foreground"
    >
      Nothing waits on this.
    </p>
    <NuxtLink
      v-for="item in blocked"
      :key="item.id"
      :to="deliveryPath(item.id)"
      class="block text-sm text-brand hover:underline"
    >
      {{ item.title }} · {{ item.mergedCount }}/{{ item.taskCount }} done
    </NuxtLink>
  </section>
</template>
