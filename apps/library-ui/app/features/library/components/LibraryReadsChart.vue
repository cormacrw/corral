<script setup lang="ts">
import type { LibraryDashboard } from '@corral/contracts'
import { VisAxis, VisStackedBar, VisXYContainer } from '@unovis/vue'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'

// Reads per day, stacked by who read: agents in Corral (runs, Juno) and
// agents outside it (MCP tokens). The librarian's own reads aren't counted.
const props = withDefaults(defineProps<{ days: LibraryDashboard['reads']['byDay'], height?: number }>(), { height: 220 })

const SERIES = [
  { key: 'inCorral', label: 'Agents in Corral', color: 'var(--series-1)' },
  { key: 'outside', label: 'Agents outside Corral', color: 'var(--series-2)' }
] as const
const config = Object.fromEntries(SERIES.map(s => [s.key, { label: s.label, color: s.color }])) satisfies ChartConfig
const data = computed(() => props.days.map((d, index) => ({ index, inCorral: d.inCorral, outside: d.outside })))
type Row = typeof data.value[number]
const y = SERIES.map(s => (d: Row) => d[s.key])
const color = (_: Row, i: number) => SERIES[i]!.color
const label = (x: number | Date) => {
  const day = props.days[Math.round(Number(x))]
  return day ? new Date(`${day.date}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : ''
}
const tooltip = componentToString(config, ChartTooltipContent, { labelFormatter: label })
const totals = computed(() => SERIES.map(s => ({ label: s.label, color: s.color, value: props.days.reduce((sum, d) => sum + d[s.key], 0) })))
const empty = computed(() => totals.value.every(t => t.value === 0))
</script>

<template>
  <div class="flex flex-col gap-3">
    <p
      v-if="empty"
      class="flex items-center justify-center text-sm text-muted-foreground"
      :style="{ height: `${height}px` }"
    >
      No agent has read the Library in the last {{ days.length }} days.
    </p>
    <ChartContainer
      v-else
      :config="config"
      class="aspect-auto"
      :style="{ height: `${height}px` }"
    >
      <VisXYContainer
        :data="data"
        :margin="{ right: 4 }"
        :padding="{ top: 8 }"
      >
        <VisStackedBar
          :x="(d: Row) => d.index"
          :y="y"
          :color="color"
          :rounded-corners="3"
          :bar-padding="0.25"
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
          :tick-format="(v: number) => Number.isInteger(v) ? String(v) : ''"
          :domain-line="false"
          :tick-line="false"
        />
        <ChartTooltip />
        <ChartCrosshair
          :template="tooltip"
          color="#0000"
        />
      </VisXYContainer>
    </ChartContainer>
    <ChartLegend :items="totals" />
  </div>
</template>
