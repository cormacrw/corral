<script setup lang="ts">
import { shortSha } from '@corral/core'
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import type { Tone } from '#layers/ui/app/lib/tone'
import { hostGauges, runnerRoles, runnerSlots, runtimeLabel } from '#layers/stable/app/lib/machines'
import { machinePath } from '#layers/stable/app/utils/stable-routes'

// One machine on the Machines page: a card that reads like the front of the
// box. A status light, a pip per slot, and gauges for what the host has left.
const props = defineProps<{ runner: RunnerInfo, status: RunnerStatus }>()

// More slots than this and pips stop being countable, so it's one bar
const MAX_PIPS = 16

const tone = computed<Tone>(() => {
  const r = props.runner
  if (!r.online && !r.needsUpdate) return 'neutral'
  return r.needsUpdate || r.paused || r.draining || r.behind ? 'warning' : 'success'
})
// Slots still held on a machine taking nothing new are work winding down
const slotTone = computed<Tone>(() => props.runner.paused || props.runner.draining ? 'warning' : 'primary')
const working = computed(() => props.runner.online && props.runner.slotsInUse > 0)
const hardware = computed(() => {
  const host = props.runner.host
  if (!host?.platform) return ''
  return [`${host.platform} ${host.arch ?? ''}`.trim(), host.cpuCount && `${host.cpuCount} CPUs`, host.cpuModel].filter(Boolean).join(' · ')
})
// A host's last readings say nothing about it once it's offline
const gauges = computed(() => props.runner.online ? hostGauges(props.runner.host) : [])

const LIGHT: Record<Tone, string> = { success: 'bg-success', warning: 'bg-warning', neutral: 'bg-muted-foreground/50', primary: 'bg-brand', info: 'bg-info', error: 'bg-destructive' }
const TILE: Record<Tone, string> = { success: 'bg-success/10 text-success', warning: 'bg-warning/10 text-warning', neutral: 'bg-muted text-muted-foreground', primary: 'bg-brand/10 text-brand', info: 'bg-info/10 text-info', error: 'bg-destructive/10 text-destructive' }
const GLOW: Record<Tone, string> = { success: 'from-success/15', warning: 'from-warning/15', neutral: 'from-muted-foreground/10', primary: 'from-brand/15', info: 'from-info/15', error: 'from-destructive/15' }
</script>

<template>
  <article
    class="group/machine relative flex flex-col overflow-hidden rounded-xl bg-card text-sm text-card-foreground ring-1 ring-foreground/10 transition-shadow focus-within:ring-2 focus-within:ring-ring hover:shadow-md hover:ring-foreground/20"
    :class="!runner.online && 'bg-card/60'"
    :data-state="tone"
    data-testid="machine-card"
  >
    <div
      class="pointer-events-none absolute inset-x-0 top-0 h-24 bg-linear-to-b to-transparent"
      :class="GLOW[tone]"
      aria-hidden="true"
    />
    <div class="relative flex flex-1 flex-col gap-4 p-4">
      <header class="flex items-start gap-3">
        <div
          class="relative flex size-10 shrink-0 items-center justify-center rounded-lg"
          :class="TILE[tone]"
        >
          <Icon
            name="i-hugeicons-server-stack-01"
            class="size-5"
          />
          <span class="absolute -top-1 -right-1 flex size-3">
            <span
              v-if="working"
              class="absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping"
              :class="LIGHT[tone]"
            />
            <span
              class="relative inline-flex size-3 rounded-full ring-2 ring-card"
              :class="LIGHT[tone]"
            />
          </span>
        </div>
        <div class="min-w-0 flex-1">
          <!-- The link covers the card; the buttons below sit above it -->
          <NuxtLink
            :to="machinePath(runner.id)"
            class="block text-base leading-tight font-semibold wrap-anywhere outline-none after:absolute after:inset-0 group-hover/machine:underline"
          >{{ runner.name }}</NuxtLink>
          <p class="mt-0.5 truncate text-xs text-muted-foreground">
            {{ runner.online ? hardware || 'Connected' : `Last seen ${new Date(runner.lastHeartbeatAt).toLocaleString()}` }}
          </p>
        </div>
        <Icon
          name="i-hugeicons-arrow-right-01"
          class="size-4 shrink-0 text-muted-foreground opacity-0 transition group-hover/machine:translate-x-0.5 group-hover/machine:opacity-100"
        />
      </header>

      <div class="flex flex-wrap items-center gap-2">
        <MachineBadges :runner="runner" />
      </div>

      <p
        v-if="runner.needsUpdate"
        class="rounded-lg bg-warning/10 p-3 text-xs text-warning"
      >
        Protocol {{ runner.protocol }} · Update to protocol {{ status.protocol }} to reconnect
      </p>
      <template v-else>
        <div data-testid="machine-slots">
          <div class="mb-1.5 flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
            <span class="font-medium tracking-wide uppercase">Slots</span>
            <span>
              <span
                v-if="runner.online"
                class="text-lg font-semibold text-foreground tabular-nums"
              >{{ runner.slotsInUse }}<span class="text-muted-foreground">/{{ runner.slots }}</span></span>
              <span class="sr-only">{{ runnerSlots(runner) }}</span>
              <span aria-hidden="true">{{ runner.online ? ' in use' : runnerSlots(runner) }}</span>
            </span>
          </div>
          <div
            v-if="runner.online"
            role="meter"
            aria-label="Slots in use"
            aria-valuemin="0"
            :aria-valuemax="runner.slots"
            :aria-valuenow="runner.slotsInUse"
            class="flex h-2.5 gap-1"
          >
            <template v-if="runner.slots <= MAX_PIPS">
              <span
                v-for="n in runner.slots"
                :key="n"
                class="flex-1 rounded-full"
                :class="n <= runner.slotsInUse ? LIGHT[slotTone] : 'bg-muted'"
              />
            </template>
            <span
              v-else
              class="flex-1 overflow-hidden rounded-full bg-muted"
            >
              <span
                class="block h-full rounded-full"
                :class="LIGHT[slotTone]"
                :style="{ width: `${Math.min(runner.slotsInUse / runner.slots, 1) * 100}%` }"
              />
            </span>
          </div>
        </div>

        <dl
          v-if="gauges.length"
          class="grid grid-cols-3 gap-3"
        >
          <div
            v-for="gauge in gauges"
            :key="gauge.key"
            :data-testid="`machine-gauge-${gauge.key}`"
          >
            <dt class="text-xs text-muted-foreground">
              {{ gauge.label }}
            </dt>
            <dd class="text-xs font-medium tabular-nums">
              {{ gauge.value }}
            </dd>
            <div
              class="mt-1 h-1 overflow-hidden rounded-full bg-muted"
              aria-hidden="true"
            >
              <div
                class="h-full rounded-full"
                :class="LIGHT[gauge.tone]"
                :style="{ width: `${gauge.percent}%` }"
              />
            </div>
          </div>
        </dl>

        <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span
            v-for="runtime in runner.runtimes"
            :key="runtime"
            class="rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground"
          >{{ runtimeLabel(runtime) }}</span>
          <span v-if="!runner.runtimes.length">No signed-in CLI</span>
          <span aria-hidden="true">·</span>
          <span>{{ runnerRoles(runner.roles) || 'No roles' }}</span>
        </div>
      </template>
    </div>

    <footer class="relative flex items-center gap-2 border-t bg-muted/40 px-4 py-2.5">
      <code
        v-if="runner.commit && !runner.needsUpdate"
        class="min-w-0 flex-1 truncate text-xs text-muted-foreground"
      >{{ shortSha(runner.commit) }}<template v-if="runner.behind && runner.serverCommit"> → {{ shortSha(runner.serverCommit) }}</template></code>
      <!-- Above the card's link, so they take their own clicks -->
      <div class="relative z-10 ml-auto flex items-center gap-1">
        <MachinePause
          :runner="runner"
          :status="status"
        />
        <MachineForget
          v-if="!runner.online"
          :runner="runner"
        />
      </div>
    </footer>
  </article>
</template>
