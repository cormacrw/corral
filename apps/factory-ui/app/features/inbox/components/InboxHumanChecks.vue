<script setup lang="ts">
import { plural } from '#layers/factory/app/utils/labels'

// What approving this review confirms (D28): its human checks, read-only. The
// approval is the attestation, so there's nothing to tick. One line by the
// Approve action, which opens to list them.
defineProps<{ checks: string[] }>()
</script>

<template>
  <details
    v-if="checks.length"
    class="group min-w-0 text-xs text-muted-foreground"
    data-testid="inbox-human-checks"
  >
    <summary class="flex w-fit max-w-full cursor-pointer list-none items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
      <Icon
        name="i-hugeicons-arrow-right-01"
        class="size-3.5 shrink-0 transition-transform group-open:rotate-90"
      />
      Approving confirms {{ plural(checks.length, 'human check') }}
    </summary>
    <ul class="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-8 break-words">
      <li
        v-for="(check, i) in checks"
        :key="i"
      >
        <MarkdownText :text="check" />
      </li>
    </ul>
  </details>
</template>
