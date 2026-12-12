// Drawing an agent's ```mermaid block (D39). Mermaid is large, so it loads
// the first time a page has a diagram. Strict security has mermaid sanitise
// its SVG (no scripts, no HTML in labels, no click handlers). Renders run one
// at a time, because initialize is global and each render may change theme.
type Mermaid = typeof import('mermaid')['default']

let loaded: Promise<Mermaid> | null = null
let queue: Promise<unknown> = Promise.resolve()
let count = 0

// Bounded LRU cache keyed by theme + source so remounts and theme toggles
// reuse rendered SVG without re-running Mermaid layout.
const MAX_CACHE = 64
// Each entry keeps the id it was drawn with, so a reuse gets a fresh one: the
// id is baked into the SVG's style selectors and marker refs, and two copies
// sharing it would point at each other's arrowheads
const svgCache = new Map<string, { id: string, svg: string }>()
const reid = ({ id, svg }: { id: string, svg: string }) => svg.replaceAll(id, `corral-mermaid-${++count}`)

const load = () => (loaded ??= import('mermaid').then(m => m.default))

// Each diagram at its own size rather than shrunk to the column, so a wide one
// scrolls in its box (like a table) instead of shrinking its text on a phone
const DIAGRAMS = ['flowchart', 'sequence', 'class', 'state', 'er', 'gantt', 'journey', 'pie', 'gitGraph', 'mindmap', 'timeline', 'quadrantChart', 'xyChart', 'block', 'sankey', 'architecture', 'requirement', 'c4', 'kanban', 'packet', 'radar']
const natural = Object.fromEntries(DIAGRAMS.map(d => [d, { useMaxWidth: false }]))

export function renderMermaid(source: string, dark: boolean, isCancelled?: () => boolean): Promise<string> {
  const key = `${dark ? 'd' : 'l'}:${source}`
  const hit = svgCache.get(key)
  if (hit !== undefined) {
    // Refresh recency
    svgCache.delete(key)
    svgCache.set(key, hit)
    return Promise.resolve(reid(hit))
  }
  const run = queue.then(async () => {
    if (isCancelled?.()) return ''
    const cached = svgCache.get(key)
    if (cached !== undefined) return reid(cached)
    const mermaid = await load()
    if (isCancelled?.()) return ''
    mermaid.initialize({ ...natural, startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', fontFamily: 'var(--font-sans)' })
    const id = `corral-mermaid-${++count}`
    try {
      const svg = (await mermaid.render(id, source)).svg
      if (svgCache.size >= MAX_CACHE) svgCache.delete(svgCache.keys().next().value!)
      svgCache.set(key, { id, svg })
      return svg
    } finally {
      // A failed render leaves its scratch element in the body
      document.getElementById(id)?.remove()
      document.getElementById(`d${id}`)?.remove()
    }
  })
  queue = run.catch(() => undefined)
  return run
}
