<script setup lang="ts">
import type { PlanSession } from '@corral/contracts'

// A conversation's header on the web. `closable`: the session exists on the server.
defineProps<{ session: PlanSession | null, closable: boolean }>()
</script>

<template>
  <header class="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4 text-sm">
    <span class="truncate font-medium">{{ session?.title }}</span>
    <div class="ms-auto flex shrink-0 items-center gap-2">
      <PlanCloseThread
        v-if="session && closable"
        :session="session"
      />
    </div>
  </header>
</template>
