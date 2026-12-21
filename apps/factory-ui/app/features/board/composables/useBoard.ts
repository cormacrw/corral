import { useQuery } from '@tanstack/vue-query'
import { parentStage } from '@corral/core'
import type { Task } from '@corral/contracts'
import { BOARD_COLUMNS, columnEntries, deliveryOnBoard, deliveryWorkingAgents, isTopLevel, matchesDeliveryFilter, matchesFilter, matchesParentFilter, onBoard, parentColumn, taskAgentIds, unfinishedPrerequisites } from '#layers/factory/app/features/board/utils/board'
import { runsQuery } from '#layers/factory/app/queries/runs'
import { deliveryTitle, deliveryWithLiveCounts, STATUS, STATUS_DOT } from '#layers/factory/app/utils/labels'

// The Board's data (design/board.md), shared by BoardDesktop and BoardMobile
// so both layouts filter the same way
export function useBoard() {
  const shell = useShell()
  const { slug, tasks: all, parents, deliveries: deliveryList, loading, error, refetch } = useProject()
  const { filters, view, search } = useBoardRouteState()

  // Each delivery's tasks, grouped once rather than filtered per card
  const tasksByDelivery = computed(() => {
    const map = new Map<string, Task[]>()
    for (const task of all.value) {
      if (!task.parentId) continue
      const list = map.get(task.parentId)
      if (list) list.push(task)
      else map.set(task.parentId, [task])
    }
    return map
  })
  const parentById = computed(() => new Map(parents.value.map(p => [p.id, p])))
  const deliveries = computed(() => [...tasksByDelivery.value.keys()])
  const deliveryIndex = computed(() => new Map(deliveries.value.map((id, i) => [id, i])))
  const deliveryLabel = (id: string) => deliveryTitle(deliveryList.value, id, deliveryIndex.value.get(id) ?? -1)
  const deliveryOptions = computed(() => deliveries.value.map((id, i) => ({ id, label: deliveryTitle(deliveryList.value, id, i) })))
  // Agents that work on tasks, for the Agent filter
  const taskAgents = computed(() => shell.agents.filter(a => a.role !== 'pm' && a.role !== 'librarian'))
  const visible = computed(() => all.value.filter(t => onBoard(t) && matchesFilter(t, filters.value, taskAgentIds(t)) && (view.value === 'all' || isTopLevel(t))))
  // Delivery details opens the delivery only when exactly one is selected
  const single = computed(() => filters.value.deliveries.length === 1 ? filters.value.deliveries[0]! : null)

  // Parents with work left or sub-tasks on the Board, so one waiting on its PR
  // stays here after its sub-tasks leave the Complete column. A collapsed
  // one-task delivery has no parent: its task is on the Board itself.
  const liveDeliveries = computed(() => deliveryList.value.map(delivery => deliveryWithLiveCounts(delivery, tasksByDelivery.value.get(delivery.id) ?? [])))
  const onBoardDeliveries = computed(() => liveDeliveries.value.filter(delivery => (delivery.taskId || delivery.branch) && deliveryOnBoard(delivery, tasksByDelivery.value.get(delivery.id) ?? [])))
  // One card per parent, in the column its stage names, in the top-level view
  const visibleDeliveries = computed(() => {
    if (view.value !== 'top') return []
    const seen = new Set(onBoardDeliveries.value.map(e => e.id))
    const emptyParents = liveDeliveries.value.filter(delivery => !seen.has(delivery.id) && Boolean(delivery.taskId && parentById.value.get(delivery.taskId)?.rollup?.total === 0))
    return [...onBoardDeliveries.value, ...emptyParents].filter(delivery => matchesDeliveryFilter(delivery, filters.value))
  })
  const activeRuns = useQuery(computed(() => ({ ...runsQuery({ active: true }), enabled: view.value === 'top' })))
  const parentCards = computed(() => visibleDeliveries.value.map((delivery) => {
    const deliveryTasks = tasksByDelivery.value.get(delivery.id) ?? []
    const stage = parentStage(delivery, deliveryTasks.filter(t => t.status !== 'backlog'))
    return { delivery, stage, workingAgents: deliveryWorkingAgents(delivery.id, deliveryTasks, activeRuns.data.value ?? [], shell.agents), waitingOn: stage === 'done' ? [] : unfinishedPrerequisites(delivery, liveDeliveries.value) }
  }).filter(card => matchesParentFilter(card, card.delivery.taskId ? parentById.value.get(card.delivery.taskId) : undefined, filters.value)))

  const shownColumns = computed(() => filters.value.statuses.length > 0 ? BOARD_COLUMNS.filter(c => filters.value.statuses.includes(c.key)) : BOARD_COLUMNS)
  const columns = computed(() => shownColumns.value.map((c) => {
    const entries = columnEntries(c.key, visible.value.filter(t => c.statuses.includes(t.status)), parentCards.value.filter(card => parentColumn(card.stage) === c.key))
    return { ...c, color: STATUS_DOT[STATUS[c.statuses[0]!].color], ...entries, count: entries.tasks.length + entries.cards.length }
  }))
  const total = computed(() => columns.value.reduce((sum, column) => sum + column.count, 0))

  return { slug, all, filters, view, search, columns, total, single, deliveryLabel, deliveryOptions, taskAgents, loading, error, refetch }
}

export type Board = ReturnType<typeof useBoard>
