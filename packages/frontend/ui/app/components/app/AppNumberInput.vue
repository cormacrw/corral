<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { inject } from 'vue'
import { FIELD_ID } from '#layers/ui/app/lib/field'
import { NumberField, NumberFieldContent, NumberFieldDecrement, NumberFieldIncrement, NumberFieldInput } from '#layers/ui/app/components/ui/number-field'

defineOptions({ inheritAttrs: false })
const fieldId = inject(FIELD_ID, undefined)
defineProps<{ min?: number, placeholder?: string, class?: HTMLAttributes['class'] }>()
const model = defineModel<number | null>()
</script>

<template>
  <NumberField
    :model-value="model ?? undefined"
    :min="min"
    :class="$props.class"
    @update:model-value="model = Number.isNaN($event) ? null : $event"
  >
    <NumberFieldContent>
      <NumberFieldDecrement />
      <NumberFieldInput
        v-bind="$attrs"
        :id="$attrs.id ?? fieldId"
        :placeholder="placeholder"
      />
      <NumberFieldIncrement />
    </NumberFieldContent>
  </NumberField>
</template>
