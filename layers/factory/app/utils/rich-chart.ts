import type { ChartSeries, ChartSpec } from '@corral/core'

// Drawing an agent's ```chart block (D39). The categorical slots are the
// dataviz palette in its fixed order: 1-4 are the app's --series-*, 5-8 are
// RichChart's own, each stepped for light and dark. Past eight a chart never
// cycles a hue: a pie folds the rest into Other, and other charts draw the
// first eight series and leave the rest to the data table.
export const SERIES_COLORS = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`)
export const MAX_DRAWN = SERIES_COLORS.length

export interface DrawnSeries extends ChartSeries {
  color: string
}

// The series a bar, line or area chart draws, each with its colour
export function drawnSeries(chart: ChartSpec): DrawnSeries[] {
  return chart.series.slice(0, MAX_DRAWN).map((s, i) => ({ ...s, color: SERIES_COLORS[i]! }))
}

export interface Slice {
  label: string
  value: number
  color: string
}

// A pie's slices in the order given, the smallest past seven folded into Other
export function pieSlices(chart: ChartSpec): Slice[] {
  const values = chart.series[0]?.values ?? []
  const slices = chart.labels.map((label, i) => ({ label, value: values[i] ?? 0 })).filter(s => s.value > 0)
  if (slices.length <= MAX_DRAWN) return slices.map((s, i) => ({ ...s, color: SERIES_COLORS[i]! }))
  const kept = new Set([...slices].sort((a, b) => b.value - a.value).slice(0, MAX_DRAWN - 1))
  const other = slices.filter(s => !kept.has(s)).reduce((sum, s) => sum + s.value, 0)
  return [...slices.filter(s => kept.has(s)), { label: 'Other', value: other }].map((s, i) => ({ ...s, color: SERIES_COLORS[i]! }))
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

// A value with the chart's unit: "%" and other symbols sit tight, words get a space
export function formatValue(value: number | null | undefined, unit?: string, short = false): string {
  if (value === null || value === undefined) return '–'
  const n = short ? compact.format(value) : full.format(value)
  if (!unit) return n
  return /^[%°‰]/.test(unit) ? `${n}${unit}` : `${n} ${unit}`
}

// An axis label short enough to sit beside its neighbours
export function shortLabel(label: string, max = 14): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label
}
