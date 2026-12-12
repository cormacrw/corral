// Shared chart tick and calendar-day helpers across Factory and Library charts.
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })

export function formatShortDate(date: Date): string {
  return SHORT_DATE.format(date)
}

export function shortChartDate(day: string): string {
  return SHORT_DATE.format(new Date(`${day}T00:00:00`))
}

export function integerTick(value: number): string {
  return Number.isInteger(value) ? String(value) : ''
}

export function startOfLocalDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
