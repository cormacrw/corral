<script setup lang="ts">
import type { RunEvent } from '@corral/contracts'

// The PM's turn in progress, at the end of the log. A Design session shows
// its designer's turn with it, under another role label.
withDefaults(defineProps<{ setup: string[], events: RunEvent[], pmName: string, working: string, roleLabel?: string }>(), { roleLabel: 'PM' })
</script>

<template>
  <RunSystemDivider
    v-for="(line, index) in setup"
    :key="index"
    :text="line"
  />
  <div class="flex max-w-full min-w-0 gap-2 motion-safe:animate-rise-in">
    <AgentAvatar
      :name="pmName"
      size="sm"
    />
    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <span class="text-xs text-muted-foreground">{{ pmName }} · {{ roleLabel }}</span>
      <RunTranscript
        :events="events"
        live
        :agent-name="pmName"
        :working="working"
        inline
      />
    </div>
  </div>
</template>
