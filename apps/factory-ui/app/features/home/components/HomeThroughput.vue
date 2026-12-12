<script setup lang="ts">
import type { Project } from '@corral/contracts'
import { VisAxis, VisStackedBar, VisXYContainer } from '@unovis/vue'
import { integerTick } from '#layers/ui/app/lib/chart'
import type { ChartConfig } from '#layers/ui/app/components/ui/chart'
import { ChartContainer, ChartCrosshair, ChartTooltip, ChartTooltipContent, componentToString } from '#layers/ui/app/components/ui/chart'
import type { MergedDay } from '#layers/factory/app/features/home/utils/figures'

// Tasks merged per day, stacked by project, in each project's own colour
const props = withDefaults(defineProps<{ rows: MergedDay[], projects: (Project & { color: string })[], height?: number, ticks?: number }>(), { height: 220, ticks: 6 })
// num-ticks is only a hint to unovis, so fewer ticks than the default are
// placed exactly: evenly spaced, inset from the edges so labels don't clip
const tickValues = computed(() => props.ticks < 6 ? Array.from({ length: props.ticks }, (_, i) => Math.round((i + 0.5) * props.rows.length / props.ticks)) : undefined)

// Keys are positional: a project ID isn't a safe CSS variable name
const config = computed(() => Object.fromEntries(props.projects.map((p, i) => [`p${i}`, { label: p.name, color: p.color }])) satisfies ChartConfig)
const data = computed(() => props.rows.map(r => ({ index: r.index, date: r.date, ...Object.fromEntries(props.projects.map((p, i) => [`p${i}`, r.byProject[p.id] ?? 0])) })))
type Row = { index: number, date: Date } & Record<string, number>
const y = computed(() => props.projects.map((_, i) => (d: Row) => d[`p${i}`] ?? 0))
const color = (_: Row, i: number) => props.projects[i]?.color ?? 'var(--muted-foreground)'
const label = (x: number | Date) => props.rows[Math.round(Number(x))]?.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) ?? ''
const MARGIN = { right: 4 }
const PADDING = { top: 8 }
const x = (d: Row) => d.index
// Built once at setup (it registers an ID), over an object kept in step with
// the projects, so a renamed, added or removed project shows in the tooltip
const tooltipConfig: ChartConfig = {}
watchEffect(() => {
  const next = config.value
  for (const key of Object.keys(tooltipConfig)) {
    if (!(key in next)) Reflect.deleteProperty(tooltipConfig, key)
  }
  Object.assign(tooltipConfig, next)
})
const tooltip = componentToString(tooltipConfig, ChartTooltipContent, { labelFormatter: label })
const legendItems = computed(() => props.projects.map(p => ({ label: p.name, color: p.color })))
const empty = computed(() => props.rows.every(r => r.total === 0))
</script>

<template>
  <div class="flex flex-col gap-3">
    <p
      v-if="empty"
      class="flex items-center justify-center text-sm text-muted-foreground"
      :style="{ height: `${height}px` }"
    >
      Nothing merged in the last 30 days.
    </p>
    <ChartContainer
      v-else
      :config="config"
      class="aspect-auto"
      :style="{ height: `${height}px` }"
    >
      <VisXYContainer
        :data="data"
        :margin="MARGIN"
        :padding="PADDING"
      >
        <VisStackedBar
          :x="x"
          :y="y"
          :color="color"
          :rounded-corners="3"
          :bar-padding="0.25"
        />
        <VisAxis
          type="x"
          :tick-format="label"
          :num-ticks="ticks"
          :tick-values="tickValues"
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
    <ChartLegend
      v-if="projects.length > 1"
      :items="legendItems"
    />
  </div>
</template>
