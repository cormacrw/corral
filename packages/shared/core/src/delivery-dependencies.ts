import { checkDependencies, findCycle, type DependencyProblem } from './dependencies.ts'
import { isTaskDone, isUnfinishedBoardTask, type CompletionState } from './completion.ts'

export interface DeliveryDependencyTask extends CompletionState {
  id: string
  parentId: string | null
  deleted?: boolean
  dependsOn: readonly string[]
  // A parent's delivery record (D31): the parent finishes with that delivery
  parentOf?: string | null
}

export type DeliveryDependencyProblem =
  | { code: 'delivery_dependency', problem: DependencyProblem, deliveries: string[] }
  | { code: 'delivery_task_deadlock', path: string[], deliveries: string[] }

// Validate the complete proposed setup, before writing it. Keys are delivery IDs;
// titles are supplied separately so errors name the deliveries a human recognises.
export function checkDeliveryDependencies(
  deliveryGraph: ReadonlyMap<string, readonly string[]>,
  tasks: readonly DeliveryDependencyTask[],
  titles: ReadonlyMap<string, string> = new Map()
): DeliveryDependencyProblem[] {
  const name = (id: string) => titles.get(id) ?? id
  const problems: DeliveryDependencyProblem[] = checkDependencies(deliveryGraph).map(problem => ({
    code: 'delivery_dependency',
    problem,
    deliveries: (problem.code === 'cycle'
      ? problem.path
      : problem.code === 'self_dependency'
        ? [problem.taskId]
        : [problem.taskId, problem.dependsOn]).map(name)
  }))
  if (problems.length) return problems

  // A delivery completion node waits on its unfinished board tasks. Each task
  // waits on its explicit prerequisites and its delivery's prerequisite deliveries.
  // A cycle here detects deadlocks through any number of deliveries/tasks, without
  // incorrectly treating every cross-delivery task edge as a delivery dependency.
  const graph = new Map<string, string[]>()
  for (const id of deliveryGraph.keys()) graph.set(`delivery:${id}`, [])
  const unfinished = tasks.filter(t => !t.deleted && !isTaskDone(t))
  const ids = new Set(unfinished.map(t => t.id))
  for (const task of unfinished) {
    // A parent waits on every sub-task, started or not, its delivery, and its own prerequisites
    if (task.parentOf) {
      graph.set(`task:${task.id}`, [
        `delivery:${task.parentOf}`,
        ...unfinished.filter(t => t.parentId === task.parentOf).map(t => `task:${t.id}`),
        ...task.dependsOn.filter(id => ids.has(id)).map(id => `task:${id}`)
      ])
      continue
    }
    graph.set(`task:${task.id}`, [
      ...task.dependsOn.filter(id => ids.has(id)).map(id => `task:${id}`),
      ...(task.parentId ? deliveryGraph.get(task.parentId) ?? [] : []).map(id => `delivery:${id}`)
    ])
    if (task.parentId && isUnfinishedBoardTask(task)) {
      graph.get(`delivery:${task.parentId}`)?.push(`task:${task.id}`)
    }
  }
  const path = findCycle(graph)
  if (path) {
    const involved = new Set<string>()
    for (const node of path) {
      const id = node.slice(5)
      const found = tasks.find(t => t.id === id)
      const parentId = node.startsWith('delivery:') ? id : found?.parentOf ?? found?.parentId
      if (parentId) involved.add(parentId)
    }
    problems.push({ code: 'delivery_task_deadlock', path, deliveries: [...involved].map(name) })
  }
  return problems
}
