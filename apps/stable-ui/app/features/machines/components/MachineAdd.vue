<script setup lang="ts">
import { shallowRef } from 'vue'
import { useMutation, useQuery } from '@tanstack/vue-query'
import { createJoinToken, JOINING_POLL_MS, stableStatusQuery } from '#layers/stable/app/queries/machines'

// Add machine: a one-time join token and the commands that use it. Run one on
// the new machine and it joins Stable; the dialog watches for it and says so.
const open = shallowRef(false)
const name = shallowRef('')
const join = useMutation(createJoinToken)
// Machines Stable already knew when the token was made, so a new one stands out.
// Null until a baseline snapshot is observed, avoiding a false positive if status
// hadn't loaded yet when the token was created.
const known = shallowRef<Set<string> | null>(null)
const connected = shallowRef(false)
const waiting = computed(() => open.value && Boolean(join.data.value))
const status = useQuery(computed(() => ({
  ...stableStatusQuery(JOINING_POLL_MS),
  enabled: waiting.value,
  refetchInterval: connected.value ? false : JOINING_POLL_MS
})))
const arrived = computed(() => {
  if (!join.data.value || !known.value) return null
  return status.data.value?.runners.find(r => !known.value!.has(r.id)) ?? null
})
watch(arrived, (next) => {
  connected.value = Boolean(next)
})
// Also on waiting: status may have loaded before the token, and an unchanged
// runner list (none yet) wouldn't fire a data-only watch again
watch([waiting, () => status.data.value], ([isWaiting, next]) => {
  if (isWaiting && next && !known.value) known.value = new Set(next.runners.map(r => r.id))
})
const expires = computed(() => join.data.value ? new Date(join.data.value.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')
const commands = computed(() => join.data.value
  ? [{ id: 'linux', label: 'New machine (Linux or WSL2 with Docker)', command: join.data.value.commands.linux }, { id: 'docker', label: 'Already has a checkout of this repo', command: join.data.value.commands.docker }]
  : [])
const copy = useCopy()

function start() {
  if (join.isPending.value) return
  known.value = status.data.value ? new Set(status.data.value.runners.map(r => r.id)) : null
  join.mutate(name.value.trim() || undefined)
}
watch(open, (next) => {
  if (!next) return
  name.value = ''
  known.value = null
  connected.value = false
  join.reset()
})
</script>

<template>
  <div>
    <AppButton
      label="Add machine"
      icon="i-hugeicons-computer-add"
      @click="open = true"
    />
    <AppModal
      v-model:open="open"
      title="Add a machine"
      description="Run one command on the new machine. It joins Stable and appears here when it connects."
      content-class="sm:max-w-xl"
    >
      <template #body>
        <form
          v-if="!join.data.value"
          class="flex flex-col gap-3"
          @submit.prevent="start"
        >
          <AppFormField
            label="Name"
            help="Optional. The machine reports its own hostname otherwise."
          >
            <AppInput
              v-model="name"
              placeholder="gaming-pc"
              autofocus
            />
          </AppFormField>
          <AppAlert
            v-if="join.error.value"
            color="error"
            variant="subtle"
            icon="i-hugeicons-alert-circle"
            :title="join.error.value.message"
          />
        </form>

        <div
          v-else
          class="flex min-w-0 flex-col gap-4"
          data-testid="join-token"
        >
          <p class="text-sm text-muted-foreground">
            The token in these commands works once and expires at {{ expires }}.
          </p>
          <div
            v-for="item in commands"
            :key="item.id"
            class="flex min-w-0 flex-col gap-1.5"
          >
            <p class="text-xs font-medium text-foreground">
              {{ item.label }}
            </p>
            <div class="flex min-w-0 items-center gap-2 rounded-lg bg-muted/50 py-2 ps-3 pe-1">
              <code
                class="min-w-0 flex-1 overflow-x-auto overscroll-x-contain font-mono text-xs whitespace-nowrap"
                :data-testid="`join-command-${item.id}`"
              >{{ item.command }}</code>
              <AppButton
                icon="i-hugeicons-copy-01"
                variant="ghost"
                color="neutral"
                size="sm"
                :aria-label="`Copy ${item.label} command`"
                class="tap-target shrink-0"
                @click="copy(item.command)"
              />
            </div>
          </div>
          <p
            class="flex items-center gap-2 text-sm"
            aria-live="polite"
            data-testid="join-progress"
          >
            <template v-if="arrived">
              <Icon
                name="i-hugeicons-tick-02"
                class="size-4 text-success"
              />
              <span><span class="font-medium">{{ arrived.name }}</span> connected.</span>
            </template>
            <template v-else>
              <Icon
                name="i-hugeicons-loading-03"
                class="size-4 animate-spin text-muted-foreground"
              />
              <span class="text-muted-foreground">Waiting for the machine to connect…</span>
            </template>
          </p>
        </div>
      </template>
      <template #footer>
        <template v-if="!join.data.value">
          <AppButton
            label="Cancel"
            color="neutral"
            variant="outline"
            @click="open = false"
          />
          <AppButton
            label="Get join command"
            :loading="join.isPending.value"
            @click="start"
          />
        </template>
        <AppButton
          v-else
          :label="arrived ? 'Done' : 'Close'"
          :color="arrived ? 'primary' : 'neutral'"
          :variant="arrived ? 'solid' : 'outline'"
          @click="open = false"
        />
      </template>
    </AppModal>
  </div>
</template>
