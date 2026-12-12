<script lang="ts">
import { computed, h, type VNodeChild } from 'vue'
import { useTaskRefText } from '#layers/factory/app/composables/useTaskRefText'
import { shownImageSrc } from '#layers/factory/app/utils/attachments'

const SAFE_HREF = /^(?:https?:|mailto:|\/(?![\\/])|#)/i
const SAFE_IMAGE = /^(?:https?:|attachment:|data:image\/(?:png|jpe?g|gif|webp|avif);|\/(?!\/))/i
const HEADING_SIZE: Record<number, string> = { 1: 'text-lg', 2: 'text-base', 3: 'text-sm' }
const MARK_TAG: Record<string, string> = { bold: 'strong', italic: 'em', strike: 's', underline: 'u', code: 'code' }
</script>

<script setup lang="ts">
// Read-only task descriptions retain their rich-text structure. Render nodes
// directly, so literal markdown characters in the editor remain literal.
interface Node {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: { type: string, attrs?: Record<string, unknown> }[]
  content?: Node[]
}
const props = defineProps<{ doc: unknown }>()
const textNode = useTaskRefText()
const safeHref = (href: unknown): href is string => typeof href === 'string' && SAFE_HREF.test(href)
const safeImageSrc = (src: unknown): src is string => typeof src === 'string' && SAFE_IMAGE.test(src)
const placeholder = () => h('p', { class: 'text-muted-foreground/70' }, 'Add a description…')
const isBlank = (node: Node) => node.type === 'paragraph' && !node.content?.length

function render(node: Node): VNodeChild {
  if (node.type === 'text') {
    const linked = node.marks?.some(mark => mark.type === 'link' && safeHref(mark.attrs?.href))
    let content: VNodeChild = linked ? node.text ?? '' : textNode(node.text ?? '')
    for (const mark of node.marks ?? []) {
      const tag = MARK_TAG[mark.type]
      if (tag) content = h(tag, tag === 'code' ? { class: 'rounded border border-border/60 bg-muted/50 px-1 font-mono text-xs' } : {}, [content])
      else if (mark.type === 'link' && safeHref(mark.attrs?.href)) {
        const href = mark.attrs.href
        content = h('a', { href, class: 'text-brand hover:underline', target: href.startsWith('/') || href.startsWith('#') ? undefined : '_blank', rel: 'noopener' }, [content])
      }
    }
    return content
  }
  const children = (node.content ?? []).map(render)
  switch (node.type) {
    case 'doc': {
      const empty = !node.content?.some(child => !isBlank(child))
      // The editor keeps a blank last paragraph to type in; it isn't content
      const shown = children.length > 1 && isBlank(node.content!.at(-1)!) ? children.slice(0, -1) : children
      return h('div', { class: 'flex min-w-0 flex-col gap-2 wrap-anywhere' }, empty ? [placeholder()] : shown)
    }
    case 'paragraph': return h('p', children.length ? children : [h('br')])
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2))
      return h(`h${level}`, { class: ['font-semibold text-foreground', HEADING_SIZE[level]] }, children)
    }
    case 'hardBreak': return h('br')
    case 'bulletList': return h('ul', { class: 'list-disc ps-5' }, children)
    case 'orderedList': return h('ol', { class: 'list-decimal ps-5', start: Number(node.attrs?.start) || 1 }, children)
    case 'listItem': return h('li', children)
    case 'blockquote': return h('blockquote', { class: 'border-s-4 border-input ps-3 text-muted-foreground' }, children)
    case 'codeBlock': return h('pre', { class: 'overflow-x-auto rounded-md border border-border/60 bg-muted/50 px-3 py-2 font-mono text-xs whitespace-pre' }, h('code', children))
    case 'horizontalRule': return h('hr', { class: 'border-border' })
    case 'image': {
      const { src, alt, title } = node.attrs ?? {}
      if (!safeImageSrc(src)) return typeof alt === 'string' ? alt : ''
      return h('img', { src: shownImageSrc(src), alt, title, class: 'max-w-full self-start rounded-md' })
    }
    default: return h('span', children)
  }
}
const tree = computed(() => props.doc ? render(props.doc as Node) : placeholder())
const Rendered = () => tree.value
</script>

<template>
  <Rendered />
</template>
