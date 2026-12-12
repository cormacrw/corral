import { computed, h } from 'vue'
import TaskLink from '#layers/factory/app/components/shared/TaskLink.vue'
import { useShell } from '#layers/factory/app/queries/shell'

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g

// Compiles one shared regex whenever the project prefixes change, instead of
// rebuilding arrays and a RegExp on every markdown/rich-text token.
export function useTaskRefText() {
  const shell = useShell()
  const pattern = computed(() => {
    const prefixes = shell.projects.map(p => p.prefix)
    if (!prefixes.length) return null
    const escaped = prefixes.map(prefix => prefix.replace(ESCAPE_RE, '\\$&'))
    return new RegExp(`\\b((?:${escaped.join('|')})-\\d+)\\b`)
  })
  return (text: string) => {
    const re = pattern.value
    if (!re || !re.test(text)) return text
    return h('span', text.split(re).map((part, i) => i % 2
      ? h(TaskLink, { taskRef: part }, () => part)
      : part))
  }
}
