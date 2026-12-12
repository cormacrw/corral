import { useQuery } from '@tanstack/vue-query'
import { parentStage } from '@corral/core'
import type { Task } from '@corral/contracts'
import { BOARD_COLUMNS, columnEntries, epicOnBoard, epicWorkingAgents, isTopLevel, matchesEpicFilter, matchesFilter, matchesParentFilter, onBoard, parentColumn, taskAgentIds, unfinishedPrerequisites } from '#layers/factory/app/features/board/utils/board'
import { runsQuery } from '#layers/factory/app/queries/runs'
import { epicTitle, epicWithLiveCounts, STATUS, STATUS_DOT } from '#layers/factory/app/utils/labels'

// The Board's data (design/board.md), shared by BoardDesktop and BoardMobile
// so both layouts filter the same way
export function useBoard() {
  const shell = useShell()
  const { slug, tasks: all, parents, epics: epicList, loading, error, refetch } = useProject()
  const { filters, view, search } = useBoardRouteState()

  const tasksByEpic = computed(() => {
    const map = new Map<string, Task[]>()
    for (const task of all.value) {
      if (!task.epicId) continue
      const list = map.get(task.epicId)
      if (list) list.push(task)
      else map.set(task.epicId, [task])
    }
    return map
  })
  const parentById = computed(() => new Map(parents.value.map(p => [p.id, p])))
  const epics = computed(() => [...tasksByEpic.value.keys()])
  const epicIndex = computed(() => new Map(epics.value.map((id, i) => [id, i])))
  const epicLabel = (id: string) => epicTitle(epicList.value, id, epicIndex.value.get(id) ?? -1)
  const epicOptions = computed(() => epics.value.map((id, i) => ({ id, label: epicTitle(epicList.value, id, i) })))
  // Agents that work on tasks, for the Agent filter
  const taskAgents = computed(() => shell.agents.filter(a => a.role !== 'pm'))
  const visible = computed(() => all.value.filter(t => onBoard(t) && matchesFilter(t, filters.value, taskAgentIds(t)) && (view.value === 'all' || isTopLevel(t))))
  // Epic details opens the epic only when exactly one is selected
  const single = computed(() => filters.value.epics.length === 1 ? filters.value.epics[0]! : null)

  // Parents with work left or sub-tasks on the Board, so one waiting on its PR
  // stays here after its sub-tasks leave the Complete column. A collapsed
  // one-task epic has no parent: its task is on the Board itself.
  const liveEpics = computed(() => epicList.value.map(epic => epicWithLiveCounts(epic, tasksByEpic.value.get(epic.id) ?? [])))
  const onBoardEpics = computed(() => liveEpics.value.filter(epic => (epic.taskId || epic.branch) && epicOnBoard(epic, tasksByEpic.value.get(epic.id) ?? [])))
  // One card per parent, in the column its stage names, in the top-level view
  const visibleEpics = computed(() => {
    if (view.value !== 'top') return []
    const seen = new Set(onBoardEpics.value.map(e => e.id))
    const emptyParents = liveEpics.value.filter(epic => !seen.has(epic.id) && Boolean(epic.taskId && parentById.value.get(epic.taskId)?.rollup?.total === 0))
    return [...onBoardEpics.value, ...emptyParents].filter(epic => matchesEpicFilter(epic, filters.value))
  })
  const activeRuns = useQuery(computed(() => ({ ...runsQuery({ active: true }), enabled: view.value === 'top' })))
  const parentCards = computed(() => visibleEpics.value.map((epic) => {
    const epicTasks = tasksByEpic.value.get(epic.id) ?? []
    const stage = parentStage(epic, epicTasks.filter(t => t.status !== 'backlog'))
    return { epic, stage, workingAgents: epicWorkingAgents(epic.id, epicTasks, activeRuns.data.value ?? [], shell.agents), waitingOn: stage === 'done' ? [] : unfinishedPrerequisites(epic, liveEpics.value) }
  }).filter(card => matchesParentFilter(card, card.epic.taskId ? parentById.value.get(card.epic.taskId) : undefined, filters.value)))

  const shownColumns = computed(() => filters.value.statuses.length > 0 ? BOARD_COLUMNS.filter(c => filters.value.statuses.includes(c.key)) : BOARD_COLUMNS)
  const columns = computed(() => shownColumns.value.map((c) => {
    const entries = columnEntries(c.key, visible.value.filter(t => c.statuses.includes(t.status)), parentCards.value.filter(card => parentColumn(card.stage) === c.key))
    return { ...c, color: STATUS_DOT[STATUS[c.statuses[0]!].color], ...entries, count: entries.tasks.length + entries.cards.length }
  }))
  const total = computed(() => columns.value.reduce((sum, column) => sum + column.count, 0))

  return { slug, all, filters, view, search, columns, total, single, epicLabel, epicOptions, taskAgents, loading, error, refetch }
}

export type Board = ReturnType<typeof useBoard>
