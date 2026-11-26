// Drawing an agent's ```mermaid block (D39). Mermaid is large, so it loads
// the first time a page has a diagram. Strict security has mermaid sanitise
// its SVG (no scripts, no HTML in labels, no click handlers). Renders run one
// at a time, because initialize is global and each render may change theme.
type Mermaid = typeof import('mermaid')['default']

let loaded: Promise<Mermaid> | null = null
let queue: Promise<unknown> = Promise.resolve()
let count = 0

const load = () => (loaded ??= import('mermaid').then(m => m.default))

// Each diagram at its own size rather than shrunk to the column, so a wide one
// scrolls in its box (like a table) instead of shrinking its text on a phone
const DIAGRAMS = ['flowchart', 'sequence', 'class', 'state', 'er', 'gantt', 'journey', 'pie', 'gitGraph', 'mindmap', 'timeline', 'quadrantChart', 'xyChart', 'block', 'sankey', 'architecture', 'requirement', 'c4', 'kanban', 'packet', 'radar']
const natural = Object.fromEntries(DIAGRAMS.map(d => [d, { useMaxWidth: false }]))

export function renderMermaid(source: string, dark: boolean): Promise<string> {
  const run = queue.then(async () => {
    const mermaid = await load()
    mermaid.initialize({ ...natural, startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', fontFamily: 'var(--font-sans)' })
    const id = `corral-mermaid-${++count}`
    try {
      return (await mermaid.render(id, source)).svg
    } finally {
      // A failed render leaves its scratch element in the body
      document.getElementById(id)?.remove()
      document.getElementById(`d${id}`)?.remove()
    }
  })
  queue = run.catch(() => undefined)
  return run
}
