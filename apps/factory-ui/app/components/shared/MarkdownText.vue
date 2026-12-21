<script lang="ts">
import type { Token, Tokens } from 'marked'
import { attachmentIdFromSrc, attachmentUrl, parseChart, VIDEO_TITLE } from '@corral/core'
import { marked } from 'marked'
import { computed, defineAsyncComponent, h, shallowRef, type VNode } from 'vue'
import { useTaskRefText } from '#layers/factory/app/composables/useTaskRefText'

const SAFE_HREF = /^(?:https?:|mailto:|\/(?![\\/])|#)/i
const CODE = 'overflow-x-auto overscroll-x-contain rounded-md border border-border/60 bg-muted/50 px-3 py-2 font-mono text-xs/5 wrap-normal whitespace-pre'

// Own chunks hoisted to module scope so mounting dozens of MarkdownText blocks
// never allocates new async component definitions or eagerly loads chart/diagram code.
const RichChart = defineAsyncComponent({
  loader: () => import('#layers/factory/app/components/shared/RichChart.vue'),
  loadingComponent: () => h('div', { 'class': 'h-64 rounded-md border border-border/60', 'aria-busy': 'true' })
})
const RichDiagram = defineAsyncComponent({
  loader: () => import('#layers/factory/app/components/shared/RichDiagram.vue')
})
const RichHtml = defineAsyncComponent({
  loader: () => import('#layers/factory/app/components/shared/RichHtml.vue')
})

function unescapeHtml(text: string): string {
  return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', '\'').replaceAll('&amp;', '&')
}
</script>

<script setup lang="ts">
// Agents write markdown (PM replies, transcripts, comments, summaries).
// Rendered from marked's tokens into Vue nodes rather than v-html, so agent
// output can never inject markup. Images show only when they're attachments
// (![name](attachment:<id>)), as thumbnails that open full size; a video
// attachment (titled "video") plays inline. A ```chart block draws a chart and a
// ```mermaid block a diagram, and a ```html block shows as a live preview in a
// sandboxed frame, the one place agent markup runs (D39); each loads its code
// only when used.
// `breaks` keeps single newlines, for text a person typed into a composer.
// Long paths, URLs and inline code wrap anywhere, so they never widen the
// thread on a phone; code blocks and tables scroll in their own box instead.
const props = defineProps<{ text: string, breaks?: boolean }>()
const textNode = useTaskRefText()
// A modal for every block of a long log adds up, so it exists only once opened
const lightbox = shallowRef<{ src: string, alt: string } | null>(null)
const lightboxOpen = shallowRef(false)

function code(token: Tokens.Code): VNode[] {
  const lang = token.lang?.trim().split(/\s/)[0]?.toLowerCase()
  if (lang === 'mermaid') return [h(RichDiagram, { source: token.text })]
  if (lang === 'html') return [h(RichHtml, { source: token.text })]
  const pre = h('pre', { class: CODE }, h('code', textNode(token.text)))
  if (lang !== 'chart') return [pre]
  const parsed = parseChart(token.text)
  if (parsed.ok) return [h(RichChart, { chart: parsed.chart })]
  return [h('div', { class: 'flex flex-col gap-1' }, [pre, h('p', { role: 'alert', class: 'text-xs text-muted-foreground' }, `Couldn't draw this chart: ${parsed.error}`)])]
}

function blocks(tokens: Token[]): VNode[] {
  return tokens.flatMap((token): VNode[] => {
    switch (token.type) {
      case 'space':
        return []
      case 'hr':
        return [h('hr', { class: 'border-border' })]
      case 'heading': {
        const depth = (token as Tokens.Heading).depth
        return [h(depth <= 2 ? 'h3' : 'h4', { class: depth <= 2 ? 'text-base font-semibold text-foreground' : 'font-semibold text-foreground' }, inline(token.tokens ?? []))]
      }
      case 'paragraph':
        return [h('p', inline(token.tokens ?? []))]
      case 'text':
        return [h('p', token.tokens ? inline(token.tokens) : textNode((token as Tokens.Text).text))]
      case 'code':
        return code(token as Tokens.Code)
      case 'blockquote':
        return [h('blockquote', { class: 'flex flex-col gap-2 border-s-4 border-input ps-3 text-muted-foreground' }, blocks(token.tokens ?? []))]
      case 'list': {
        const list = token as Tokens.List
        return [h(list.ordered ? 'ol' : 'ul', {
          class: ['flex flex-col gap-1 ps-5', list.ordered ? 'list-decimal' : 'list-disc'],
          start: list.ordered && typeof list.start === 'number' && list.start !== 1 ? list.start : undefined
        }, list.items.map(item => h('li', { class: 'ps-0.5' }, item.task ? [h('input', { type: 'checkbox', checked: item.checked, disabled: true, class: 'me-1.5 align-middle' }), ...listItem(item)] : listItem(item))))]
      }
      case 'table': {
        const table = token as Tokens.Table
        const cell = (c: Tokens.TableCell, header: boolean) => h(header ? 'th' : 'td', { class: ['min-w-24 border border-input px-2 py-1 text-start wrap-anywhere', header && 'bg-input/50 font-medium'] }, inline(c.tokens))
        return [h('div', { class: 'overflow-x-auto overscroll-x-contain' }, h('table', { class: 'border-collapse text-xs' }, [
          h('thead', h('tr', table.header.map(c => cell(c, true)))),
          h('tbody', table.rows.map(row => h('tr', row.map(c => cell(c, false)))))
        ]))]
      }
      default:
        return token.raw.trim() ? [h('p', textNode(token.raw.trim()))] : []
    }
  })
}

// Tight list items are bare inline text; loose ones are paragraphs
function listItem(item: Tokens.ListItem): VNode[] | (VNode | string)[] {
  const loose = item.tokens.some(t => t.type !== 'text')
  if (!loose) return item.tokens.flatMap(t => t.type === 'text' && t.tokens ? inline(t.tokens) : [textNode((t as Tokens.Text).text)])
  return [h('div', { class: 'flex flex-col gap-1' }, blocks(item.tokens))]
}

function inline(tokens: Token[], linkRefs = true): (VNode | string)[] {
  return tokens.map((token): VNode | string => {
    switch (token.type) {
      case 'strong': return h('strong', { class: 'font-semibold text-foreground' }, inline(token.tokens ?? [], linkRefs))
      case 'em': return h('em', inline(token.tokens ?? [], linkRefs))
      case 'del': return h('s', inline(token.tokens ?? [], linkRefs))
      case 'codespan': return h('code', { class: 'rounded border border-border/60 bg-muted/50 px-1 py-px font-mono text-xs wrap-anywhere' }, linkRefs ? textNode(unescapeHtml((token as Tokens.Codespan).text)) : unescapeHtml((token as Tokens.Codespan).text))
      case 'br': return h('br')
      case 'link': {
        const href = (token as Tokens.Link).href
        if (!SAFE_HREF.test(href)) return h('span', inline(token.tokens ?? [], linkRefs))
        return h('a', { href, target: href.startsWith('/') || href.startsWith('#') ? undefined : '_blank', rel: 'noopener', class: 'text-brand hover:underline' }, inline(token.tokens ?? [], false))
      }
      case 'image': {
        const image = token as Tokens.Image
        const id = attachmentIdFromSrc(image.href)
        if (!id) return image.text
        const src = attachmentUrl(id)
        if (image.title === VIDEO_TITLE) {
          return h('video', {
            src,
            'controls': true,
            'preload': 'metadata',
            'playsinline': true,
            'aria-label': image.text || 'video',
            'class': 'my-1 block max-h-96 w-full max-w-lg rounded-md border border-border bg-black'
          }, h('a', { href: src, class: 'text-brand hover:underline' }, image.text || 'Download the video'))
        }
        return h('button', {
          'type': 'button',
          'class': 'me-1 inline-block cursor-zoom-in overflow-hidden rounded-md border border-border align-top',
          'aria-label': `Open ${image.text || 'image'} full size`,
          'onClick': () => {
            lightbox.value = { src, alt: image.text }
            lightboxOpen.value = true
          }
        }, h('img', { src, alt: image.text, loading: 'lazy', class: 'block max-h-40 max-w-full object-contain sm:max-w-60' }))
      }
      case 'text': return token.tokens ? h('span', inline(token.tokens, linkRefs)) : linkRefs ? textNode(unescapeHtml((token as Tokens.Text).text)) : unescapeHtml((token as Tokens.Text).text)
      default: return unescapeHtml('text' in token && typeof token.text === 'string' ? token.text : token.raw)
    }
  })
}

// Memoize lexed tokens and VNodes so lightbox toggles or unrelated parent
// re-renders never re-lex markdown.
const tokens = computed(() => marked.lexer(props.text, { ...marked.defaults, breaks: props.breaks }))
const nodes = computed(() => blocks(tokens.value))
const Rendered = () => nodes.value
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2 wrap-anywhere">
    <Rendered />
    <AppModal
      v-if="lightbox"
      v-model:open="lightboxOpen"
      :title="lightbox.alt || 'Image'"
      content-class="max-w-5xl"
      @after:leave="lightbox = null"
    >
      <template #body>
        <img
          :src="lightbox.src"
          :alt="lightbox.alt"
          class="max-h-[80vh] w-full object-contain"
        >
      </template>
    </AppModal>
  </div>
</template>
