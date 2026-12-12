<script setup lang="ts">
import { effectScope, shallowRef, watch } from 'vue'
import { useNow } from '#layers/ui/app/composables/useNow'
import { duration } from '#layers/factory/app/utils/labels'

// How long something ran (static when `to` is set) or has been running (ticks
// on a single shared 1s clock while active, stopping as soon as it ends).
const props = withDefaults(defineProps<{ from: string | null, to?: string | null }>(), { to: null })
const tick = shallowRef<number | undefined>(undefined)

watch(() => props.to, (ended, _prev, onCleanup) => {
  if (ended) {
    tick.value = undefined
    return
  }
  const scope = effectScope()
  scope.run(() => {
    const now = useNow(1000)
    watch(now, (value) => {
      tick.value = value
    }, { immediate: true })
  })
  onCleanup(() => scope.stop())
}, { immediate: true })
</script>

<template>
  {{ duration(from, to, tick) }}
</template>
