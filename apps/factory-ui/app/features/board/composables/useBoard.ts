import { useQuery } from '@tanstack/vue-query'
import { parentStage } from '@corral/core'
import { BOARD_COLUMNS, columnEntries, deliveryOnBoard, deliveryWorkingAgents, isTopLevel, matchesDeliveryFilter, matchesFilter, matchesParentFilter, onBoard, parentColumn, taskAgentIds, unfinishedPrerequisites } from '#layers/factory/app/features/board/utils/board'
import { runsQuery } from '#layers/factory/app/queries/runs'
import { deliveryTitle, deliveryWithLiveCounts, STATUS, STATUS_DOT } from '#layers/factory/app/utils/labels'

// The Board's data (design/board.md), shared by BoardDesktop and BoardMobile
// so both layouts filter the same way
export function useBoard() {
  const shell = useShell()
  const { slug, tasks: all, parents, deliveries: deliveryList, loading, error, refetch } = useProject()
  const { filters, view, search } = useBoardRouteState()

  const deliveries = computed(() => [...new Set(all.value.map(t => t.parentId).filter((id): id is string => Boolean(id)))])
  const deliveryLabel = (id: string) => deliveryTitle(deliveryList.value, id, deliveries.value.indexOf(id))
  const deliveryOptions = computed(() => deliveries.value.map(id => ({ id, label: deliveryLabel(id) })))
  // Agents that work on tasks, for the Agent filter
  const taskAgents = computed(() => shell.agents.filter(a => a.role !== 'pm'))
  const visible = computed(() => all.value.filter(t => onBoard(t) && matchesFilter(t, filters.value, taskAgentIds(t)) && (view.value === 'all' || isTopLevel(t))))
  // Delivery details opens the delivery only when exactly one is selected
  const single = computed(() => filters.value.deliveries.length === 1 ? filters.value.deliveries[0]! : null)

  // Parents with work left or sub-tasks on the Board, so one waiting on its PR
  // stays here after its sub-tasks leave the Complete column. A collapsed
  // one-task delivery has no parent: its task is on the Board itself.
  const liveDeliveries = computed(() => deliveryList.value.map(delivery => deliveryWithLiveCounts(delivery, all.value)))
  const onBoardDeliveries = computed(() => liveDeliveries.value.filter(delivery => (delivery.taskId || delivery.branch) && deliveryOnBoard(delivery, all.value.filter(t => t.parentId === delivery.id))))
  // One card per parent, in the column its stage names, in the top-level view
  const emptyParents = computed(() => liveDeliveries.value.filter(delivery => parents.value.some(p => p.id === delivery.taskId && p.rollup?.total === 0)))
  const visibleDeliveries = computed(() => view.value === 'top' ? [...onBoardDeliveries.value, ...emptyParents.value.filter(e => !onBoardDeliveries.value.includes(e))].filter(delivery => matchesDeliveryFilter(delivery, filters.value)) : [])
  const activeRuns = useQuery(computed(() => ({ ...runsQuery({ active: true }), enabled: view.value === 'top' })))
  const parentCards = computed(() => visibleDeliveries.value.map((delivery) => {
    const stage = parentStage(delivery, all.value.filter(t => t.parentId === delivery.id && t.status !== 'backlog'))
    return { delivery, stage, workingAgents: deliveryWorkingAgents(delivery.id, all.value, activeRuns.data.value ?? [], shell.agents), waitingOn: stage === 'done' ? [] : unfinishedPrerequisites(delivery, liveDeliveries.value) }
  }).filter(card => matchesParentFilter(card, parents.value.find(p => p.id === card.delivery.taskId), filters.value)))

  const shownColumns = computed(() => filters.value.statuses.length > 0 ? BOARD_COLUMNS.filter(c => filters.value.statuses.includes(c.key)) : BOARD_COLUMNS)
  const columns = computed(() => shownColumns.value.map((c) => {
    const entries = columnEntries(c.key, visible.value.filter(t => c.statuses.includes(t.status)), parentCards.value.filter(card => parentColumn(card.stage) === c.key))
    return { ...c, color: STATUS_DOT[STATUS[c.statuses[0]!].color], ...entries, count: entries.tasks.length + entries.cards.length }
  }))
  const total = computed(() => visible.value.length + visibleDeliveries.value.length)

  return { slug, all, filters, view, search, columns, total, single, deliveryLabel, deliveryOptions, taskAgents, loading, error, refetch }
}

export type Board = ReturnType<typeof useBoard>
