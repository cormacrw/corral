import { sql } from 'drizzle-orm'
import { check, foreignKey, index, primaryKey, uuid } from 'drizzle-orm/pg-core'
// Import cycle with tasks.ts: both ends of an edge are parent tasks. See schema.ts.
import { tasks } from './tasks.ts'
import { factory } from './schemas.ts'

// A parent task waiting on another parent's PR to merge gates its subtasks'
// developer claims; core validates the combined graph with task edges (D31).
// Both ends are keyed through projectId, so an edge can't cross projects.
export const deliveryDependencies = factory.table('delivery_dependencies', {
  projectId: uuid().notNull(),
  parentId: uuid().notNull(),
  dependsOnParentId: uuid().notNull()
}, t => [
  primaryKey({ columns: [t.parentId, t.dependsOnParentId] }),
  index().on(t.dependsOnParentId),
  foreignKey({ name: 'delivery_dependencies_parent_same_project_fk', columns: [t.projectId, t.parentId], foreignColumns: [tasks.projectId, tasks.id] }).onDelete('cascade'),
  foreignKey({ name: 'delivery_dependencies_depends_on_same_project_fk', columns: [t.projectId, t.dependsOnParentId], foreignColumns: [tasks.projectId, tasks.id] }).onDelete('cascade'),
  check('delivery_dependencies_not_self', sql`${t.parentId} <> ${t.dependsOnParentId}`)
])
