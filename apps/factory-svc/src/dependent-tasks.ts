import { schema, type Executor } from '@corral/db'
import { and, eq, isNull } from 'drizzle-orm'
import { holdsDeliveryOpenSql } from './delivery-sql.ts'
import type { EventBus } from './events.ts'
import { markDelivered, parentDependents } from './parents.ts'
import { loadTasks } from './task-views.ts'

const { deliveries, deliveryDependencies, taskDependencies, tasks } = schema

// Called after completion commits, including designs and spikes without a PR.
// Return IDs as well as publishing, so the scheduler bypasses wake intervals.
export async function publishDependents(db: Executor, events: EventBus, taskId: string): Promise<string[]> {
  const ids = (await db.select({ id: taskDependencies.taskId }).from(taskDependencies)
    .where(eq(taskDependencies.dependsOnId, taskId))).map(t => t.id)
  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId))
  if (task?.parentId) await markDelivered(db, task.parentId)
  return publish(db, events, [...ids, ...task?.parentId ? await deliveryDependents(db, task.parentId) : []])
}

// Called when a delivery PR merges (D22, D27): tasks in dependent deliveries can start,
// and so can tasks elsewhere that depend on one of its tasks
export async function publishDeliveryDependents(db: Executor, events: EventBus, parentId: string): Promise<string[]> {
  const crossDelivery = await db.select({ id: taskDependencies.taskId }).from(taskDependencies)
    .innerJoin(tasks, eq(tasks.id, taskDependencies.dependsOnId))
    .where(eq(tasks.parentId, parentId))
  return publish(db, events, [...await deliveryDependents(db, parentId), ...crossDelivery.map(t => t.id)])
}

async function deliveryDependents(db: Executor, parentId: string): Promise<string[]> {
  const [open] = await db.select({ id: tasks.id }).from(tasks).innerJoin(deliveries, eq(deliveries.id, tasks.parentId))
    .where(and(eq(deliveries.id, parentId), holdsDeliveryOpenSql(tasks, deliveries))).limit(1)
  if (open) return []
  const waiting = await db.select({ id: tasks.id }).from(deliveryDependencies)
    .innerJoin(tasks, eq(tasks.parentId, deliveryDependencies.parentId))
    .where(and(eq(deliveryDependencies.dependsOnParentId, parentId), isNull(tasks.deletedAt)))
  return [...waiting.map(t => t.id), ...await parentDependents(db, parentId)]
}

async function publish(db: Executor, events: EventBus, taskIds: string[]): Promise<string[]> {
  const ids = [...new Set(taskIds)]
  for (const task of await loadTasks(db, ids)) events.publish({ type: 'task.updated', task })
  return ids
}
