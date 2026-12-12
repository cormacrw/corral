import type { Project } from '@corral/contracts'
import { taskCounts } from '#layers/factory/app/utils/labels'

// Everything the sidebar shows, derived once so its sections stay presentational
export function useSidebarData() {
  const shell = useShell()
  const lists = useAllProjectLists(() => shell.projects)
  const route = useRoute()

  const expanded = useLocalStorage<Record<string, boolean>>('corral.sidebar.projects', {})
  const isExpanded = (project: Project) => expanded.value[project.id] ?? true
  const toggle = (project: Project) => {
    expanded.value = { ...expanded.value, [project.id]: !isExpanded(project) }
  }

  const counts = computed(() => new Map(shell.projects.map(p => [p.id, taskCounts(lists.tasks.value[p.id] ?? [])])))
  const isActive = (path: string) => route.path === path || route.path.startsWith(`${path}/`)

  return { shell, counts, isActive, isExpanded, toggle }
}
