<script lang="ts">
import { VisAxis, VisStackedBar, VisXYContainer } from '@unovis/vue'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'
import { formatShortDate, integerTick } from '#layers/ui/app/lib/chart'
import type { OutcomeDay } from '#layers/factory/app/features/agents/utils/fleet'
import { END_TONES, RUN_TONE } from '#layers/factory/app/features/agents/utils/fleet'

const TONES = END_TONES.map(tone => ({ tone, ...RUN_TONE[tone] }))
const CONFIG = Object.fromEntries(TONES.map(t => [t.tone, { label: t.label, color: t.color }])) satisfies ChartConfig
const LEGEND = TONES.map(t => ({ label: t.label, color: t.color }))
type Row = { index: number } & OutcomeDay['byTone']
const X = (d: Row) => d.index
const Y = TONES.map(t => (d: Row) => d[t.tone])
const COLOR = (_: Row, i: number) => TONES[i]!.color
const MARGIN = { right: 4 }
const PADDING = { top: 8 }
</script>

<script setup lang="ts">
// One agent's finished runs per day, stacked by how they ended, in the run
// timeline's colours (design/agent.md, Activity)
const props = withDefaults(defineProps<{ days: OutcomeDay[], height?: number }>(), { height: 200 })

const data = computed<Row[]>(() => props.days.map(d => ({ index: d.index, ...d.byTone })))
const label = (x: number | Date) => {
  const date = props.days[Math.round(Number(x))]?.date
  return date ? formatShortDate(date) : ''
}
const tooltip = componentToString(CONFIG, ChartTooltipContent, { labelFormatter: label })
const empty = computed(() => props.days.every(d => d.total === 0))
</script>

<template>
  <div class="flex flex-col gap-3">
    <p
      v-if="empty"
      class="flex items-center justify-center text-sm text-muted-foreground"
      :style="{ height: `${height}px` }"
    >
      No finished runs in the last {{ days.length }} days.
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
    <ChartLegend :items="LEGEND" />
  </div>
</template>
