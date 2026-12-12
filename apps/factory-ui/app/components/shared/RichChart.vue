<script setup lang="ts">
import type { ChartSpec } from '@corral/core'
import { CurveType, Donut } from '@unovis/ts'
import { VisArea, VisAxis, VisCrosshair, VisDonut, VisGroupedBar, VisLine, VisSingleContainer, VisStackedBar, VisTooltip, VisXYContainer } from '@unovis/vue'
import { useElementSize } from '@vueuse/core'
import { computed, h, ref, render, type VNode } from 'vue'
import { drawnSeries, formatValue, MAX_DRAWN, pieSlices, shortLabel, type Slice } from '#layers/factory/app/utils/rich-chart'

// An agent's ```chart block, drawn (D39). Loaded only when a message has one,
// from MarkdownText. Unovis is the chart library the rest of the app uses.
// Agent-written names and labels reach tooltips only as text in Vue vnodes,
// so they can't inject markup. A table of the numbers is a click away, for
// exact values and for light-mode slots with low contrast (dataviz).
const props = defineProps<{ chart: ChartSpec }>()

const root = ref<HTMLElement>()
const { width } = useElementSize(root)
const showTable = ref(false)
const HEIGHT = 220
const XY_PADDING = { top: 8 }
const Y_DOMAIN_MIN: [number | undefined, number | undefined] = [undefined, 0]
const sliceValue = (d: Slice) => d.value
const sliceColor = (d: Slice) => d.color

const series = computed(() => drawnSeries(props.chart))
const slices = computed<Slice[]>(() => props.chart.type === 'pie' ? pieSlices(props.chart) : [])
const hidden = computed(() => props.chart.type === 'pie' ? 0 : props.chart.series.length - MAX_DRAWN)
const stacked = computed(() => props.chart.stacked === true)

type Row = { i: number, values: (number | undefined)[] }
const rows = computed<Row[]>(() => props.chart.labels.map((_, i) => ({
  i,
  values: series.value.map(s => s.values[i] ?? (stacked.value || props.chart.type === 'bar' ? 0 : undefined))
})))
const x = (d: Row) => d.i
const ys = computed(() => series.value.map((_, k) => (d: Row) => d.values[k]))
const barColor = (_: Row, k: number) => series.value[k]?.color
const lineColor = (_: Row[], k: number) => series.value[k]?.color

// The x axis labels every step-th category, as many as fit the width
const xTicks = computed(() => {
  const len = props.chart.labels.length
  const fit = Math.max(2, Math.floor((width.value || 320) / 72))
  const step = Math.max(1, Math.ceil(len / fit))
  const ticks: number[] = []
  for (let i = 0; i < len; i += step) ticks.push(i)
  return ticks
})
const xLabel = (tick: number | Date) => {
  const i = Number(tick)
  return Number.isInteger(i) ? shortLabel(props.chart.labels[i] ?? '') : ''
}
const yLabel = (tick: number | Date) => formatValue(Number(tick), props.chart.unit, true)

// A tooltip's body, built as vnodes and handed to unovis as an element
function tooltip(title: string, items: { name: string, color: string, value: number | null | undefined }[]): HTMLElement {
  const el = document.createElement('div')
  const node: VNode = h('div', { class: 'flex min-w-32 flex-col gap-1 text-xs' }, [
    h('div', { class: 'font-medium text-foreground' }, title),
    ...items.map(item => h('div', { class: 'flex items-center gap-2' }, [
      h('span', { class: 'size-2.5 shrink-0 rounded-xs', style: { background: item.color } }),
      h('span', { class: 'flex-1 text-muted-foreground' }, item.name),
      h('span', { class: 'font-medium text-foreground tabular-nums' }, formatValue(item.value, props.chart.unit))
    ]))
  ])
  render(node, el)
  return el
}
const crosshairTemplate = (d: Row) => tooltip(props.chart.labels[d.i] ?? '', series.value.map(s => ({ name: s.name, color: s.color, value: s.values[d.i] })))

const pieTotal = computed(() => slices.value.reduce((sum, s) => sum + s.value, 0))
const percent = (value: number) => pieTotal.value ? `${Math.round((value / pieTotal.value) * 100)}%` : ''
const pieTriggers = computed(() => ({
  [Donut.selectors.segment]: (d: { data: Slice }) => tooltip(d.data.label, [{ name: percent(d.data.value), color: d.data.color, value: d.data.value }])
}))

const legend = computed(() => props.chart.type === 'pie'
  ? slices.value.map(s => ({ label: s.label, color: s.color, value: `${formatValue(s.value, props.chart.unit)} · ${percent(s.value)}` }))
  : series.value.length > 1 ? series.value.map(s => ({ label: s.name, color: s.color })) : [])
</script>

<template>
  <figure
    ref="root"
    data-rich-chart
    class="flex max-w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-card p-3"
    data-testid="rich-chart"
    :style="chart.type === 'bar' ? { '--vis-crosshair-line-stroke-width': '0px' } : undefined"
  >
    <figcaption class="flex items-start justify-between gap-3">
      <span class="text-sm font-medium text-foreground">{{ chart.title ?? (series.length === 1 && chart.type !== 'pie' ? series[0]!.name : '') }}</span>
      <button
        type="button"
        class="shrink-0 text-xs text-muted-foreground hover:text-foreground"
        :aria-pressed="showTable"
        @click="showTable = !showTable"
      >
        {{ showTable ? 'Show chart' : 'Show data' }}
      </button>
    </figcaption>

    <div
      v-if="showTable"
      class="overflow-x-auto overscroll-x-contain"
    >
      <table class="border-collapse text-xs">
        <thead>
          <tr>
            <th class="border border-input bg-input/50 px-2 py-1 text-start font-medium" />
            <th
              v-for="s in chart.series"
              :key="s.name"
              class="border border-input bg-input/50 px-2 py-1 text-end font-medium"
            >
              {{ s.name }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(label, i) in chart.labels"
            :key="i"
          >
            <td class="border border-input px-2 py-1">
              {{ label }}
            </td>
            <td
              v-for="s in chart.series"
              :key="s.name"
              class="border border-input px-2 py-1 text-end tabular-nums"
            >
              {{ formatValue(s.values[i], chart.unit) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <template v-else>
      <VisSingleContainer
        v-if="chart.type === 'pie'"
        :data="slices"
        :height="HEIGHT"
      >
        <VisDonut
          :value="sliceValue"
          :color="sliceColor"
          :arc-width="32"
          :pad-angle="0.02"
          :corner-radius="2"
          :central-label="formatValue(pieTotal, chart.unit, true)"
        />
        <VisTooltip :triggers="pieTriggers" />
      </VisSingleContainer>

      <VisXYContainer
        v-else
        :data="rows"
        :height="HEIGHT"
        :padding="XY_PADDING"
        :y-domain-min-constraint="Y_DOMAIN_MIN"
      >
        <VisStackedBar
          v-if="chart.type === 'bar' && stacked"
          :x="x"
          :y="ys"
          :color="barColor"
          :rounded-corners="4"
          :bar-padding="0.25"
          :bar-max-width="56"
        />
        <VisGroupedBar
          v-else-if="chart.type === 'bar'"
          :x="x"
          :y="ys"
          :color="barColor"
          :rounded-corners="4"
          :group-padding="0.2"
          :bar-padding="0.1"
          :group-max-width="120"
        />
        <VisArea
          v-else-if="chart.type === 'area' && stacked"
          :x="x"
          :y="ys"
          :color="lineColor"
          :curve-type="CurveType.Linear"
          :opacity="0.7"
        />
        <template v-else-if="chart.type === 'area'">
          <VisArea
            v-for="(y, k) in ys"
            :key="k"
            :x="x"
            :y="y"
            :color="series[k]!.color"
            :curve-type="CurveType.Linear"
            :opacity="0.18"
            :line="true"
            :line-width="2"
          />
        </template>
        <VisLine
          v-else
          :x="x"
          :y="ys"
          :color="lineColor"
          :curve-type="CurveType.Linear"
          :line-width="2"
        />
        <VisAxis
          type="x"
          :tick-values="xTicks"
          :tick-format="xLabel"
          :grid-line="false"
          :domain-line="false"
          :tick-line="false"
        />
        <VisAxis
          type="y"
          :num-ticks="4"
          :tick-format="yLabel"
          :domain-line="false"
          :tick-line="false"
        />
        <VisTooltip />
        <VisCrosshair
          :x="x"
          :y="ys"
          :y-stacked="stacked ? ys : undefined"
          :template="crosshairTemplate"
          :color="chart.type === 'bar' ? '#0000' : barColor"
        />
      </VisXYContainer>
    </template>

    <ChartLegend
      v-if="legend.length && !showTable"
      :items="legend"
    />
    <p
      v-if="hidden > 0 && !showTable"
      class="text-xs text-muted-foreground"
    >
      {{ hidden }} more series in the data
    </p>
  </figure>
</template>

<style>
/* A 2px gap of the card between stacked segments (dataviz spacers) */
[data-rich-chart] [class$='-stacked-bar-component'] path[class$='-bar'] {
  stroke: var(--card);
  stroke-width: 2px;
}
/* Categorical slots 5-8 of the dataviz palette, past the app's four */
[data-rich-chart] {
  --series-5: #ee7fac;
  --series-6: #008a17;
  --series-7: #6a4ce2;
  --series-8: #ec4647;
}
.dark [data-rich-chart] {
  --series-5: #e24d8b;
  --series-6: #0aac23;
  --series-7: #9887ef;
  --series-8: #eb6263;
}
</style>
