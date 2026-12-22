<script setup lang="ts">
import type { TurnBuildState } from '#layers/design/app/features/design-module/utils/session'
import { plural } from '#layers/design/app/features/design-module/utils/design'

// A designer turn's preview rebuild, under its reply (D41): rebuilding with
// the commit, then rebuilt with how long it took and what it changed, marked
// when its bundle is the one the preview shows. A failed rebuild says the
// preview still shows an earlier turn, with its log and Ask for a fix.
const props = defineProps<{ build: TurnBuildState }>()
const emit = defineEmits<{ askFix: [] }>()
const short = (commit: string | null) => commit?.slice(0, 7) ?? ''
// "Preview rebuilt · commit · seconds · stories changed", leaving out what it doesn't know
const rebuilt = computed(() => {
  const b = props.build
  if (b.kind !== 'built') return ''
  return ['Preview rebuilt', short(b.commit), b.seconds === null ? '' : `${Math.round(b.seconds)}s`, `${plural(b.stories, 'story', 'stories')} changed`].filter(Boolean).join(' · ')
})
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-1.5 ps-10"
    :data-state="props.build.kind"
    data-testid="design-turn-build"
  >
    <p
      v-if="props.build.kind === 'rebuilding'"
      class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
    >
      <Icon
        name="i-hugeicons-loading-03"
        class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      />
      <span>Rebuilding the preview{{ props.build.commit ? ` from ${short(props.build.commit)}` : '' }}…</span>
    </p>
    <template v-else-if="props.build.kind === 'built'">
      <p class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Icon
          name="i-hugeicons-checkmark-circle-02"
          class="size-3.5 shrink-0 text-success"
        />
        <span>{{ rebuilt }}</span>
      </p>
      <AppBadge
        v-if="props.build.inPreview"
        variant="outline"
        color="neutral"
        class="self-start"
        data-testid="design-in-preview"
      >
        In the preview
      </AppBadge>
    </template>
    <template v-else>
      <AppAlert
        color="error"
        variant="subtle"
        icon="i-hugeicons-alert-circle"
        title="The preview didn't rebuild"
        :description="`${props.build.error ? `${props.build.error}. ` : ''}${props.build.showing ? `The preview still shows turn ${props.build.showing}.` : 'There is no preview yet.'}${props.build.commit ? ` The changes are on the branch at ${short(props.build.commit)}.` : ''}`"
        :actions="[{ label: 'Ask for a fix', icon: 'i-hugeicons-wrench-01', color: 'error', variant: 'outline', onClick: () => emit('askFix') }]"
        data-testid="design-turn-build-failed"
      />
      <DesignBuildLog
        v-if="props.build.log"
        :log="props.build.log"
      />
    </template>
  </div>
</template>
