<script lang="ts">
import type { HTMLAttributes } from 'vue'
import { computed, inject, shallowRef } from 'vue'
import { cn } from 'cn'
import { FIELD_ID } from '#layers/ui/app/lib/field'
import { Button } from '#layers/ui/app/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#layers/ui/app/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '#layers/ui/app/components/ui/popover'

const SIZES = { xs: 'h-6 text-xs', sm: 'h-7 text-xs', md: 'h-8', lg: 'h-9' }
</script>

<script setup lang="ts" generic="Item extends string | Record<string, any>">
// A searchable picker: shadcn's combobox recipe (Popover + Command) behind one
// component. `valueKey` picks the model's value out of object items.
defineOptions({ inheritAttrs: false })
const fieldId = inject(FIELD_ID, undefined)
const props = withDefaults(defineProps<{
  items: readonly Item[]
  valueKey?: string
  labelKey?: string
  searchInput?: boolean | { placeholder?: string }
  multiple?: boolean
  placeholder?: string
  icon?: string
  disabled?: boolean
  loading?: boolean
  size?: 'xs' | 'sm' | 'md' | 'lg'
  variant?: string
  // An inline field, as in a task's properties: plain text until hovered,
  // focused or open, when it shows its background and chevron
  inline?: boolean
  contentClass?: HTMLAttributes['class']
  class?: HTMLAttributes['class']
  // What the trigger reads, in place of the selected items' names
  label?: string
  labelTestid?: string
}>(), { valueKey: 'value', labelKey: 'label', searchInput: false, size: 'md', placeholder: undefined, icon: undefined, contentClass: undefined, class: undefined, variant: undefined, label: undefined, labelTestid: undefined })

type Value = unknown
const model = defineModel<Value>()
const open = shallowRef(false)

const options = computed(() => props.items.map((item) => {
  const obj = typeof item === 'object' ? (item as Record<string, unknown>) : null
  const value: Value = obj ? obj[props.valueKey] : item
  return {
    raw: item,
    value,
    key: String(value),
    label: String(obj ? obj[props.labelKey] : item),
    icon: obj ? (obj.icon as string | undefined) : undefined
  }
}))
const selected = computed(() => props.multiple ? (model.value as Value[] | undefined) ?? [] : [model.value])
const selectedSet = computed(() => new Set(selected.value))
const summary = computed(() => props.label ?? options.value.filter(o => selectedSet.value.has(o.value)).map(o => o.label).join(', '))
const searchPlaceholder = computed(() => typeof props.searchInput === 'object' ? props.searchInput.placeholder : 'Search…')

function choose(value: Value) {
  if (!props.multiple) {
    model.value = value
    open.value = false
    return
  }
  const values = selected.value
  model.value = selectedSet.value.has(value) ? values.filter(v => v !== value) : [...values, value]
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        v-bind="$attrs"
        :id="$attrs.id ?? fieldId"
        :variant="variant === 'ghost' || inline ? 'ghost' : 'outline'"
        size="sm"
        role="combobox"
        :aria-expanded="open"
        :disabled="disabled || loading"
        :class="cn('w-full justify-between font-normal', SIZES[size], inline && 'group/inline disabled:opacity-100', props.class)"
      >
        <slot
          name="leading"
          :model-value="model"
        >
          <Icon
            v-if="icon"
            :name="icon"
          />
        </slot>
        <span
          :class="['min-w-0 flex-1 truncate text-start', !summary && 'text-muted-foreground']"
          :data-testid="labelTestid"
        >{{ summary || placeholder }}</span>
        <Icon
          :name="loading ? 'i-hugeicons-loading-03' : 'i-hugeicons-arrow-down-01'"
          :class="['size-4 shrink-0 text-muted-foreground', loading && 'animate-spin motion-reduce:animate-none', inline && !loading && 'opacity-0 group-hover/inline:opacity-100 group-focus-visible/inline:opacity-100 group-aria-expanded/inline:opacity-100 group-disabled/inline:hidden']"
        />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      align="start"
      :class="cn('w-(--reka-popover-trigger-width) min-w-48 p-0', contentClass)"
    >
      <slot name="content-top" />
      <Command>
        <CommandInput
          v-if="searchInput"
          :placeholder="searchPlaceholder"
        />
        <CommandList>
          <CommandEmpty>No results</CommandEmpty>
          <CommandGroup>
            <CommandItem
              v-for="option in options"
              :key="option.key"
              :value="option.label"
              @select="choose(option.value)"
            >
              <slot
                name="item-leading"
                :item="option.raw"
              >
                <Icon
                  v-if="option.icon"
                  :name="option.icon"
                />
              </slot>
              <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
              <Icon
                v-if="selectedSet.has(option.value)"
                name="i-hugeicons-tick-02"
                class="ms-auto size-4"
              />
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>
</template>
