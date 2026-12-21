// An agent's ```html block as the document its sandboxed frame shows (D39).
// The frame has an opaque origin (sandbox="allow-scripts" only), and this
// policy, which comes before anything the agent wrote, lets it load nothing:
// no fetch, no remote image, style, script or font (D32). A later meta in the
// agent's own markup can only tighten a policy, never loosen it.
export const HTML_PREVIEW_SANDBOX = 'allow-scripts'
export const HTML_PREVIEW_CSP = 'default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:; font-src data:'
const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`

export const HTML_HEIGHT_MESSAGE = 'corral-html-height'
export const HTML_HEIGHT = { min: 120, max: 800, fallback: 320 } as const

// Tells the parent how tall the content is, now and whenever it changes. The
// root element's own height, not its scrollHeight, which is never less than
// the frame's and so could only grow; a layout that fills the viewport keeps
// the height it was given. The frame's origin is opaque, so the message can't
// name a target origin; the parent checks which window sent it instead.
const HEIGHT_SCRIPT = `<script>(() => {
  const post = () => parent.postMessage({ type: '${HTML_HEIGHT_MESSAGE}', height: Math.max(document.documentElement.offsetHeight, document.body ? document.body.scrollHeight : 0) }, '*')
  addEventListener('load', post)
  addEventListener('DOMContentLoaded', () => {
    post()
    if (typeof ResizeObserver === 'function') new ResizeObserver(post).observe(document.documentElement)
  })
})()</script>`

// The doctype keeps the mockup out of quirks mode; the policy is the first
// thing in the document after it. `measured` leaves the height script out, for
// a frame whose size is fixed.
export function htmlPreviewDocument(source: string, measured = true): string {
  return `<!doctype html>${CSP_META}${measured ? HEIGHT_SCRIPT : ''}${source}`
}

// A height a frame reported, as the height to give it; null when it isn't one
export function htmlPreviewHeight(data: unknown): number | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, height } = data as { type?: unknown, height?: unknown }
  if (type !== HTML_HEIGHT_MESSAGE || typeof height !== 'number' || !Number.isFinite(height)) return null
  return Math.min(HTML_HEIGHT.max, Math.max(HTML_HEIGHT.min, Math.ceil(height)))
}
