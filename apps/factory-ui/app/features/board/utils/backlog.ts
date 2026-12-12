import { isTaskDone } from '@corral/core'
import type { Delivery, Task } from '@corral/contracts'
import { deliveryTitle } from '#layers/factory/app/utils/labels'

// The Backlog's delivery groups (design/backlog.md)
export interface BacklogGroup {
  id: string
  title: string
  rows: Task[]
  merged: number
  total: number
  movableCount: number
}

type Row = Pick<Task, 'ref' | 'title' | 'status' | 'type' | 'mergedAt' | 'updatedAt'>

export const backlogGroupOf = (task: Pick<Task, 'parentTask' | 'parentId'>): string =>
  task.parentTask ? task.parentId! : 'none'

export function matchesBacklog(task: Row, search: string, showCompleted: boolean): boolean {
  return (task.status === 'backlog' || (showCompleted && isTaskDone(task))) && (!search || `${task.ref} ${task.title}`.toLowerCase().includes(search.toLowerCase()))
}

// Every group that has a row to show. Its progress counts the group's whole
// task list, not only the rows.
export function backlogGroups(tasks: Task[], rows: Task[], deliveries: Pick<Delivery, 'id' | 'title'>[]): BacklogGroup[] {
  const counts = new Map<string, { merged: number, total: number }>()
  for (const task of tasks) {
    const id = backlogGroupOf(task)
    let entry = counts.get(id)
    if (!entry) {
      entry = { merged: 0, total: 0 }
      counts.set(id, entry)
    }
    entry.total++
    if (isTaskDone(task)) entry.merged++
  }

  const rowsByGroup = new Map<string, { rows: Task[], movableCount: number }>()
  for (const task of rows) {
    const id = backlogGroupOf(task)
    let entry = rowsByGroup.get(id)
    if (!entry) {
      entry = { rows: [], movableCount: 0 }
      rowsByGroup.set(id, entry)
    }
    entry.rows.push(task)
    if (task.status === 'backlog') entry.movableCount++
  }

  const groups: BacklogGroup[] = []
  let index = 0
  for (const [id, { merged, total }] of counts) {
    const groupRows = rowsByGroup.get(id)
    if (groupRows && groupRows.rows.length > 0) {
      groups.push({
        id,
        title: id === 'none' ? 'On their own' : deliveryTitle(deliveries, id, index),
        rows: groupRows.rows,
        merged,
        total,
        movableCount: groupRows.movableCount
      })
    }
    index++
  }
  return groups
}

export const movableRows = (group: Pick<BacklogGroup, 'rows'>) => group.rows.filter(t => t.status === 'backlog')

export const moveGroupLabel = (group: Pick<BacklogGroup, 'rows'> & { movableCount?: number }) =>
  (group.movableCount ?? movableRows(group).length) === 1 ? 'Move to board' : 'Move all to board'
