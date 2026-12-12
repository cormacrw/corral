<script setup lang="ts">
import { computed } from 'vue'

// A bare trend line: no axes, no tooltip. The number beside it carries the value.
// Pure SVG so StatTile never pulls in Unovis/D3 on pages without charts.
const props = withDefaults(defineProps<{ values: number[], color?: string }>(), { color: 'var(--brand)' })

const WIDTH = 100
const HEIGHT = 32
const PAD = 2

const paths = computed(() => {
  const vals = props.values
  if (!vals.length) return { line: '', area: '' }
  // Scaled to the data's own max (values can be fractions, e.g. minutes)
  const max = Math.max(...vals) || 1
  const innerH = HEIGHT - PAD * 2
  const step = vals.length > 1 ? WIDTH / (vals.length - 1) : WIDTH
  const pts = vals.map((v, i): [number, number] => [
    vals.length > 1 ? i * step : WIDTH / 2,
    PAD + innerH * (1 - Math.max(0, v) / max)
  ])
  if (pts.length === 1) {
    const [, y] = pts[0]!
    return {
      line: `M 0 ${y} L ${WIDTH} ${y}`,
      area: `M 0 ${HEIGHT - PAD} L 0 ${y} L ${WIDTH} ${y} L ${WIDTH} ${HEIGHT - PAD} Z`
    }
  }
  // Smooth cubic bezier (monotone-like midpoint tangents clamped to segment range)
  let line = `M ${pts[0]![0]} ${pts[0]![1]}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!
    const [x1, y1] = pts[i]!
    const mx = (x0 + x1) / 2
    line += ` C ${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1}`
  }
  const last = pts.at(-1)!
  const area = `${line} L ${last[0]} ${HEIGHT - PAD} L ${pts[0]![0]} ${HEIGHT - PAD} Z`
  return { line, area }
})
</script>

<template>
  <div class="min-w-0">
    <svg
      v-if="paths.line"
      :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
      preserveAspectRatio="none"
      class="block h-8 w-full overflow-visible"
      aria-hidden="true"
    >
      <path
        :d="paths.area"
        :fill="color"
        fill-opacity="0.15"
      />
      <path
        :d="paths.line"
        fill="none"
        :stroke="color"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    </svg>
  </div>
</template>
