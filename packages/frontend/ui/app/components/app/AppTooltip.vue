<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipTrigger } from '#layers/ui/app/components/ui/tooltip'

defineProps<{ text?: string, disabled?: boolean }>()
</script>

<template>
  <slot v-if="disabled || !text" />
  <Tooltip
    v-else
    :delay-duration="200"
  >
    <TooltipTrigger as-child>
      <slot />
    </TooltipTrigger>
    <TooltipContent>{{ text }}</TooltipContent>
  </Tooltip>
</template>
