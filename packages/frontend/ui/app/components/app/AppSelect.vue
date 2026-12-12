<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { computed, inject } from 'vue'
import { cn } from 'cn'
import { FIELD_ID } from '#layers/ui/app/lib/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#layers/ui/app/components/ui/select'

type SelectOption = string | { label: string, value: string, disabled?: boolean }

defineOptions({ inheritAttrs: false })
const fieldId = inject(FIELD_ID, undefined)
const props = defineProps<{ items: readonly SelectOption[], placeholder?: string, disabled?: boolean, class?: HTMLAttributes['class'] }>()
const model = defineModel<string>()
const options = computed(() => props.items.map(item => typeof item === 'string' ? { label: item, value: item } : item))
</script>

<template>
  <Select
    v-model="model"
    :disabled="disabled"
  >
    <SelectTrigger
      v-bind="$attrs"
      :id="$attrs.id ?? fieldId"
      size="sm"
      :class="cn('w-full', props.class)"
    >
      <SelectValue :placeholder="placeholder" />
    </SelectTrigger>
    <SelectContent>
      <SelectItem
        v-for="item in options"
        :key="item.value"
        :value="item.value"
        :disabled="item.disabled"
      >
        {{ item.label }}
      </SelectItem>
    </SelectContent>
  </Select>
</template>
