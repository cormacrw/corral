<script lang="ts">
import type { LibraryDashboard } from '@corral/contracts'
import { CurveType } from '@unovis/ts'
import { VisArea, VisAxis, VisLine, VisXYContainer } from '@unovis/vue'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'
import { integerTick, shortChartDate } from '#layers/ui/app/lib/chart'

const CONFIG = { pages: { label: 'Pages', color: 'var(--series-1)' } } satisfies ChartConfig
type Row = { index: number, pages: number }
const X = (d: Row) => d.index
const Y = (d: Row) => d.pages
const MARGIN = { right: 4 }
const PADDING = { top: 8 }
</script>

<script setup lang="ts">
// Pages in the Library on each day: one series, named by the card's title
const props = withDefaults(defineProps<{ days: LibraryDashboard['growth'], height?: number }>(), { height: 220 })

const data = computed<Row[]>(() => props.days.map((d, index) => ({ index, pages: d.pages })))
const label = (x: number | Date) => {
  const day = props.days[Math.round(Number(x))]
  return day ? shortChartDate(day.date) : ''
}
const tooltip = componentToString(CONFIG, ChartTooltipContent, { labelFormatter: label })
</script>

<template>
  <ChartContainer
    :config="CONFIG"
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
        :x="X"
        :y="Y"
        color="var(--series-1)"
        :opacity="0.12"
        :curve-type="CurveType.StepAfter"
      />
      <VisLine
        :x="X"
        :y="Y"
        color="var(--series-1)"
        :line-width="2"
        :curve-type="CurveType.StepAfter"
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
        color="var(--series-1)"
      />
    </VisXYContainer>
  </ChartContainer>
</template>
