<script setup lang="ts">
import type { LibraryDashboard } from '@corral/contracts'
import { CurveType } from '@unovis/ts'
import { VisArea, VisAxis, VisLine, VisXYContainer } from '@unovis/vue'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'

// Pages in the Library on each day: one series, named by the card's title
const props = withDefaults(defineProps<{ days: LibraryDashboard['growth'], height?: number }>(), { height: 220 })

const config = { pages: { label: 'Pages', color: 'var(--series-1)' } } satisfies ChartConfig
const data = computed(() => props.days.map((d, index) => ({ index, pages: d.pages })))
type Row = typeof data.value[number]
const label = (x: number | Date) => {
  const day = props.days[Math.round(Number(x))]
  return day ? new Date(`${day.date}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : ''
}
const tooltip = componentToString(config, ChartTooltipContent, { labelFormatter: label })
</script>

<template>
  <ChartContainer
    :config="config"
    class="aspect-auto"
    cursor
    :style="{ height: `${height}px` }"
  >
    <VisXYContainer
      :data="data"
      :margin="{ right: 4 }"
      :padding="{ top: 8 }"
    >
      <VisArea
        :x="(d: Row) => d.index"
        :y="(d: Row) => d.pages"
        color="var(--series-1)"
        :opacity="0.12"
        :curve-type="CurveType.StepAfter"
      />
      <VisLine
        :x="(d: Row) => d.index"
        :y="(d: Row) => d.pages"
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
        :tick-format="(v: number) => Number.isInteger(v) ? String(v) : ''"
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
