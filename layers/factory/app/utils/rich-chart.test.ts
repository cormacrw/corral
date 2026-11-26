import { describe, expect, it } from 'vitest'
import { drawnSeries, pieSlices, SERIES_COLORS } from '#layers/factory/app/utils/rich-chart'

describe('rich charts', () => {
  it('folds a pie past eight slices into Other, keeping the total and never reusing a colour', () => {
    const values = Array.from({ length: 12 }, (_, i) => i + 1)
    const slices = pieSlices({ type: 'pie', labels: values.map(v => `s${v}`), series: [{ name: 'n', values }] })
    expect(slices).toHaveLength(SERIES_COLORS.length)
    expect(slices.at(-1)).toEqual(expect.objectContaining({ label: 'Other', value: 1 + 2 + 3 + 4 + 5 }))
    expect(slices.reduce((sum, s) => sum + s.value, 0)).toBe(78)
    expect(new Set(slices.map(s => s.color)).size).toBe(slices.length)
  })

  it('draws at most eight series, each in its own colour', () => {
    const series = Array.from({ length: 10 }, (_, i) => ({ name: `s${i}`, values: [i] }))
    const drawn = drawnSeries({ type: 'line', labels: ['a'], series })
    expect(drawn.map(s => s.name)).toEqual(series.slice(0, 8).map(s => s.name))
    expect(new Set(drawn.map(s => s.color)).size).toBe(8)
  })
})
