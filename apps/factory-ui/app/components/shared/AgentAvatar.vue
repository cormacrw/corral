<script setup lang="ts">
import { useShell } from '#layers/factory/app/queries/shell'
import { initials } from '#layers/factory/app/utils/labels'

// An agent's avatar, or the human's ("You"), with the working status dot
// (shared working indicator). Shows their profile picture when they have
// one and initials otherwise; `src` overrides the lookup (e.g. a preview).
// AppAvatar stops at 3xl, so 4xl overrides its box and initials, keeping the
// half-height type of its other sizes.
const props = withDefaults(defineProps<{
  name: string
  working?: boolean
  size?: '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '3xl' | '4xl'
  src?: string | null
}>(), { working: false, size: 'sm', src: undefined })
const shell = useShell()
const picture = computed(() => {
  if (props.src !== undefined) return props.src ?? undefined
  if (props.name === 'You') return shell.profile?.avatarUrl ?? undefined
  const key = props.name.toLowerCase()
  const agent = shell.agentsByName ? shell.agentsByName.get(key) : shell.agents.find(a => a.name.toLowerCase() === key)
  return agent?.avatarUrl ?? undefined
})
</script>

<template>
  <span class="relative inline-flex shrink-0">
    <AppAvatar
      :src="picture"
      :text="initials(props.name)"
      :size="props.size === '4xl' ? '3xl' : props.size"
      :class="props.size === '4xl' && 'size-24 text-5xl'"
      :alt="props.name"
    />
    <span
      v-if="props.working"
      class="absolute -end-0.5 -bottom-0.5 flex size-2.5"
      aria-hidden="true"
    >
      <span class="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75 motion-reduce:hidden" />
      <span class="relative inline-flex size-2.5 rounded-full border border-border bg-success" />
    </span>
  </span>
</template>
