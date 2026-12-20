<script setup lang="ts">
import { plural } from '#layers/factory/app/utils/labels'

// What approving this review confirms (D28): its human checks, read-only. The
// approval is the attestation, so there's nothing to tick.
defineProps<{ checks: string[] }>()
</script>

<template>
  <div
    v-if="checks.length"
    class="min-w-0 rounded-lg border border-border p-3 text-sm"
    data-testid="inbox-human-checks"
  >
    <p class="font-medium">
      Approving confirms {{ plural(checks.length, 'human check') }}
    </p>
    <ul class="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
      <li
        v-for="(check, i) in checks"
        :key="i"
      >
        <MarkdownText :text="check" />
      </li>
    </ul>
  </div>
</template>
