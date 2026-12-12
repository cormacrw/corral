<script lang="ts">
import { ROLE_LABELS, type AgentRole } from '@corral/core'
import { CurveType } from '@unovis/ts'
import { VisArea, VisAxis, VisXYContainer } from '@unovis/vue'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'
import type { TokenDay } from '#layers/factory/app/features/agents/utils/fleet'
import { TOKEN_ROLES } from '#layers/factory/app/features/agents/utils/fleet'
import { tokens } from '#layers/factory/app/utils/labels'

const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)']
const MARGIN = { left: 36, right: 4 }
const PADDING = { top: 8 }
</script>

<script setup lang="ts">
// Tokens per day (input, cache writes and output), stacked by role. An
// agent's page passes `only` its own role, which keeps that role's colour.
const props = withDefaults(defineProps<{ days: TokenDay[], height?: number, only?: AgentRole }>(), { height: 220, only: undefined })

const roles = computed(() => TOKEN_ROLES.map((role, i) => ({ role, label: ROLE_LABELS[role], color: COLORS[i]! })).filter(r => !props.only || r.role === props.only))
const config = computed<ChartConfig>(() => Object.fromEntries(roles.value.map(r => [r.role, { label: r.label, color: r.color }])))
const data = computed(() => props.days.map(d => ({ index: d.index, ...d.byRole })))
type Row = typeof data.value[number]
const x = (d: Row) => d.index
const y = computed(() => roles.value.map(r => (d: Row) => d[r.role]))
const color = (_: Row, i: number) => roles.value[i]!.color
const label = (value: number | Date) => props.days[Math.round(Number(value))]?.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) ?? ''
const tooltip = computed(() => componentToString(config.value, ChartTooltipContent, { labelFormatter: label }))
const legendItems = computed(() => roles.value.map(r => ({ label: r.label, color: r.color })))
const empty = computed(() => props.days.every(d => Object.values(d.byRole).every(n => n === 0)))
</script>

<template>
  <div class="flex flex-col gap-3">
    <p
      v-if="empty"
      class="flex items-center justify-center text-sm text-muted-foreground"
      :style="{ height: `${height}px` }"
    >
      No tokens used in the last {{ days.length }} days.
    </p>
    <ChartContainer
      v-else
      :config="config"
      class="aspect-auto"
      cursor
      :style="{ height: `${height}px` }"
    >
      <VisXYContainer
        :data="data"
        :margin="MARGIN"
        :padding="PADDING"
      >
        <VisArea
          :x="x"
          :y="y"
          :color="color"
          :opacity="0.55"
          :curve-type="CurveType.MonotoneX"
        />
        <VisAxis
          type="x"
          :tick-format="label"
          :num-ticks="5"
          :grid-line="false"
          :domain-line="false"
          :tick-line="false"
        />
        <VisAxis
          type="y"
          :num-ticks="3"
          :tick-format="tokens"
          :domain-line="false"
          :tick-line="false"
        />
        <ChartTooltip />
        <ChartCrosshair
          :template="tooltip"
          :color="color"
        />
      </VisXYContainer>
    </ChartContainer>
    <ChartLegend
      v-if="!only"
      :items="legendItems"
    />
  </div>
</template>
