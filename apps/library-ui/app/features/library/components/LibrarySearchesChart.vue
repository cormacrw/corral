<script lang="ts">
import type { LibraryDashboard } from '@corral/contracts'
import { VisAxis, VisStackedBar, VisXYContainer } from '@unovis/vue'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'
import { integerTick, shortChartDate } from '#layers/ui/app/lib/chart'

const SERIES = [
  { key: 'unanswered', label: 'Found nothing', color: 'var(--series-4)' },
  { key: 'answered', label: 'Found something', color: 'color-mix(in oklab, var(--muted-foreground) 35%, transparent)' }
] as const
const CONFIG = Object.fromEntries(SERIES.map(s => [s.key, { label: s.label, color: s.color }])) satisfies ChartConfig
type Row = { index: number, unanswered: number, answered: number }
const X = (d: Row) => d.index
const Y = SERIES.map(s => (d: Row) => d[s.key])
const COLOR = (_: Row, i: number) => SERIES[i]!.color
const MARGIN = { right: 4 }
const PADDING = { top: 8 }
</script>

<script setup lang="ts">
// Searches per day, stacked by whether they found anything: the ones that
// found nothing at the bottom, so their trend reads off the baseline. The
// librarian's own searches aren't counted.
const props = withDefaults(defineProps<{ days: LibraryDashboard['reads']['searchesByDay'], height?: number }>(), { height: 220 })

const data = computed<Row[]>(() => props.days.map((d, index) => ({ index, unanswered: d.unanswered, answered: d.answered })))
const label = (x: number | Date) => {
  const day = props.days[Math.round(Number(x))]
  return day ? shortChartDate(day.date) : ''
}
const tooltip = componentToString(CONFIG, ChartTooltipContent, { labelFormatter: label })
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
      No agent searched the Library in the last {{ days.length }} days.
    </p>
    <ChartContainer
      v-else
      :config="CONFIG"
      class="aspect-auto"
      :style="{ height: `${height}px` }"
    >
      <VisXYContainer
        :data="data"
        :margin="MARGIN"
        :padding="PADDING"
      >
        <VisStackedBar
          :x="X"
          :y="Y"
          :color="COLOR"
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
          :tick-format="integerTick"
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
