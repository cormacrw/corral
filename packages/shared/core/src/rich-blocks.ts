import { attachmentIdFromSrc } from './attachments.ts'

// Rich agent output (D39). Agents write markdown everywhere; on top of it they
// can use four things. The first three stay data rather than markup; the
// fourth is markup, so the web app shows it only inside a sandboxed frame:
// - media: ![name](attachment:<id>) for an image, ![name](attachment:<id> "video")
//   for a video, both uploaded first with upload_media
// - charts: a ```chart fenced block holding a ChartSpec as JSON
// - diagrams: a ```mermaid fenced block
// - mockups: a ```html fenced block of self-contained HTML
// The web app draws them; everything that wants plain text (previews,
// notifications, prompts) shows a short stand-in instead.

const CHART_TYPES = ['bar', 'line', 'area', 'pie'] as const
type ChartType = typeof CHART_TYPES[number]

export interface ChartSeries {
  name: string
  // One per label; null is a gap
  values: (number | null)[]
}

export interface ChartSpec {
  type: ChartType
  title?: string
  // The x axis (bar, line, area) or the slices (pie)
  labels: string[]
  series: ChartSeries[]
  // Shown after values on the axis and in tooltips, e.g. "ms" or "%"
  unit?: string
  // Bars and areas stacked rather than side by side
  stacked?: boolean
}

// What the title of a video reference is
export const VIDEO_TITLE = 'video'

const MEDIA_LIMITS = { labels: 200, series: 12, title: 200 } as const

type ChartParse = { ok: true, chart: ChartSpec } | { ok: false, error: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

// A chart block's JSON, checked. The error says what to fix, for the agent
// (when validating what it wrote) and for the reader (shown under the block).
export function parseChart(text: string): ChartParse {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { ok: false, error: `The chart isn't valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isRecord(raw)) return { ok: false, error: 'A chart is a JSON object with type, labels and series' }
  const { type, title, labels, series, unit, stacked } = raw
  if (!CHART_TYPES.includes(type as ChartType)) return { ok: false, error: `A chart's type is one of ${CHART_TYPES.join(', ')}` }
  if (title !== undefined && typeof title !== 'string') return { ok: false, error: 'A chart\'s title is a string' }
  if (unit !== undefined && typeof unit !== 'string') return { ok: false, error: 'A chart\'s unit is a string' }
  if (stacked !== undefined && typeof stacked !== 'boolean') return { ok: false, error: 'A chart\'s stacked is true or false' }
  if (!Array.isArray(labels) || labels.length === 0 || labels.length > MEDIA_LIMITS.labels) return { ok: false, error: `A chart has 1 to ${MEDIA_LIMITS.labels} labels` }
  if (!labels.every(l => typeof l === 'string' || (typeof l === 'number' && Number.isFinite(l)))) return { ok: false, error: 'A chart\'s labels are strings or numbers' }
  if (!Array.isArray(series) || series.length === 0 || series.length > MEDIA_LIMITS.series) return { ok: false, error: `A chart has 1 to ${MEDIA_LIMITS.series} series` }
  if (type === 'pie' && series.length !== 1) return { ok: false, error: 'A pie chart has exactly one series' }
  const parsed: ChartSeries[] = []
  for (const [i, s] of series.entries()) {
    if (!isRecord(s) || !Array.isArray(s.values)) return { ok: false, error: `series[${i}] needs name and values` }
    if (s.values.length !== labels.length) return { ok: false, error: `series[${i}] has ${s.values.length} values for ${labels.length} labels` }
    if (!s.values.every(v => v === null || (typeof v === 'number' && Number.isFinite(v)))) return { ok: false, error: `series[${i}]'s values are numbers (or null for a gap)` }
    if (type === 'pie' && s.values.some(v => typeof v === 'number' && v < 0)) return { ok: false, error: 'A pie chart\'s values are not negative' }
    parsed.push({ name: typeof s.name === 'string' ? s.name : `Series ${i + 1}`, values: s.values as (number | null)[] })
  }
  return {
    ok: true,
    chart: {
      type: type as ChartType,
      ...(typeof title === 'string' && title.trim() && { title: title.trim().slice(0, MEDIA_LIMITS.title) }),
      labels: labels.map(l => String(l)),
      series: parsed,
      ...(typeof unit === 'string' && unit.trim() && { unit: unit.trim() }),
      ...(stacked === true && { stacked: true })
    }
  }
}

// The markdown that shows an uploaded file: what upload_media hands back
export function mediaMarkdown(id: string, name: string, mimeType: string): string {
  const alt = name.replace(/[[\]\\]/g, '').trim() || (mimeType.startsWith('video/') ? 'video' : 'image')
  return mimeType.startsWith('video/') ? `![${alt}](attachment:${id} "${VIDEO_TITLE}")` : `![${alt}](attachment:${id})`
}

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*(chart|mermaid|html)\b[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n)? {0,3}\1[ \t]*\r?$/gim
const MEDIA = /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)/g

function chartStandIn(body: string): string {
  const parsed = parseChart(body)
  if (!parsed.ok) return '[chart]'
  return parsed.chart.title ? `[chart: ${parsed.chart.title}]` : '[chart]'
}

// The most HTML one block may hold, so one message can't carry a huge document
export const HTML_BLOCK_MAX_BYTES = 200 * 1024

function htmlStandIn(body: string): string {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.replace(/\s+/g, ' ').trim()
  return title ? `[mockup: ${title.slice(0, MEDIA_LIMITS.title)}]` : '[mockup]'
}

function blockStandIn(lang: string, body: string): string {
  switch (lang.toLowerCase()) {
    case 'chart': return chartStandIn(body)
    case 'html': return htmlStandIn(body)
    default: return '[diagram]'
  }
}

// Markdown with each chart, diagram, mockup and attached image or video replaced by a
// short stand-in, for previews and anything else that shows plain text
export function richBlocksToText(markdown: string): string {
  return markdown
    .replace(FENCE, (_match, _fence: string, lang: string, body: string) => blockStandIn(lang, body))
    .replace(MEDIA, (match, alt: string, src: string, dq?: string, sq?: string) => {
      if (!attachmentIdFromSrc(src)) return match
      const kind = (dq ?? sq) === VIDEO_TITLE ? 'video' : 'image'
      return alt.trim() ? `[${kind}: ${alt.trim()}]` : `[${kind}]`
    })
}

// What's wrong with the charts and mockups in something an agent wrote, so the tool that
// takes it can refuse it with the fix rather than show a broken block
export function richBlockIssues(markdown: string): string[] {
  const issues: string[] = []
  let n = 0
  let html = 0
  for (const match of markdown.matchAll(FENCE)) {
    const lang = match[2]!.toLowerCase()
    if (lang === 'chart') {
      n += 1
      const parsed = parseChart(match[3]!)
      if (!parsed.ok) issues.push(`Chart ${n}: ${parsed.error}`)
    } else if (lang === 'html') {
      html += 1
      const bytes = new TextEncoder().encode(match[3]!).length
      if (bytes > HTML_BLOCK_MAX_BYTES) issues.push(`Html block ${html}: it is ${Math.ceil(bytes / 1024)} KB and the most a block can hold is ${HTML_BLOCK_MAX_BYTES / 1024} KB; make the mockup smaller`)
    }
  }
  return issues
}
