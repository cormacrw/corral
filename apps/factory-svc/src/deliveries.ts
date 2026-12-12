import { deliveryPrEventLabel, type Delivery, type DeliveryDetail, type DeliveryFixDeveloper, type DeliveryHistoryEntry, type DeliverySync, type PatchDeliveryInput } from '@corral/contracts'
import { ACTIVE_OPERATION_STATES, ACTIVE_RUN_STATES, actorLabel, deliveryCounts, isPrFree, isUuid, richTextToMarkdown, taskRef, type Actor, type CompletionState } from '@corral/core'
import { schema, type Executor, type DeliveryRow, type ProjectRow } from '@corral/db'
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { actorNames } from './actor-names.ts'
import { appendAudit, auditEvent, auditText, readAudit, toAuditEntries, type AuditView } from './audit.ts'
import { deliveryFixRuns } from './delivery-fixes.ts'
import { ApiFailure, notFound } from './errors.ts'
import type { InvalidatedDeliveries } from './delivery-review-state.ts'
import type { EventBus } from './events.ts'
import { pullRequestUrl } from './github.ts'
import { getRun } from './runs.ts'
import { deferredConflicts, openDecision } from './operations.ts'
import { checkParentCycles, deliveredAt, listedTaskId, syncParentContent } from './parents.ts'
import { toTasks } from './task-views.ts'

const { agents, auditLog, deliveries, deliveryDependencies, runs, taskIntegrationOperations, projects, tasks } = schema

// Deliveries group a plan's tasks (D9). Counts leave out Drafts and Backlog tasks, which aren't on
// the board yet; the detail includes them so the canvas shows the whole plan.
export async function listDeliveries(db: Executor, project: ProjectRow): Promise<Delivery[]> {
  const rows = await db.select().from(deliveries).where(and(eq(deliveries.projectId, project.id), isNotNull(deliveries.reviewMode))).orderBy(asc(deliveries.createdAt))
  if (rows.length === 0) return []
  const ids = rows.map(r => r.id)
  const [taskRows, edges] = await Promise.all([
    db.select({ parentId: tasks.parentId, status: tasks.status, type: tasks.type, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol, deletedAt: tasks.deletedAt }).from(tasks)
      .where(and(eq(tasks.projectId, project.id), isNotNull(tasks.parentId))),
    db.select().from(deliveryDependencies).where(or(inArray(deliveryDependencies.parentId, ids), inArray(deliveryDependencies.dependsOnParentId, ids)))
  ])
  const tasksOf = Map.groupBy(taskRows, t => t.parentId!)
  const dependsOn = Map.groupBy(edges, e => e.parentId)
  const blocks = Map.groupBy(edges, e => e.dependsOnParentId)
  const syncs = await deliverySyncs(db, rows)
  const parents = parentRefs(project, rows)
  return rows.map(row => toDelivery(row, project, tasksOf.get(row.id) ?? [], [...dependsOn.get(row.id) ?? [], ...blocks.get(row.id) ?? []], syncs.get(row.id) ?? null, parents))
}

// A delivery without its tasks: what `delivery.updated` carries and PATCH returns
export async function loadDelivery(db: Executor, parentId: string): Promise<Delivery> {
  const { row, project } = await findDelivery(db, parentId)
  const [taskRows, edges, syncs] = await Promise.all([
    db.select({ status: tasks.status, type: tasks.type, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol, deletedAt: tasks.deletedAt }).from(tasks).where(eq(tasks.parentId, parentId)),
    db.select().from(deliveryDependencies).where(or(eq(deliveryDependencies.parentId, parentId), eq(deliveryDependencies.dependsOnParentId, parentId))),
    deliverySyncs(db, [row])
  ])
  return toDelivery(row, project, taskRows, edges, syncs.get(row.id) ?? null, parentRefs(project, [row]))
}

// `delivery.updated` carries the delivery without its tasks
export async function publishDelivery(db: Executor, events: EventBus, parentId: string): Promise<void> {
  events.publish({ type: 'delivery.updated', delivery: await loadDelivery(db, parentId) })
}

// Runs a write that may invalidate deliveries' reviews, then publishes those
// deliveries once it has committed. Not for a write inside another transaction.
export async function withInvalidatedDeliveries<T>(db: Executor, events: EventBus, write: (invalidated: InvalidatedDeliveries) => Promise<T>): Promise<T> {
  const invalidated: InvalidatedDeliveries = new Map()
  const result = await write(invalidated)
  await publishInvalidatedDeliveries(db, events, invalidated)
  return result
}

// Flush only after the enclosing transaction commits, never from a savepoint.
export async function publishInvalidatedDeliveries(db: Executor, events: EventBus, invalidated: InvalidatedDeliveries): Promise<void> {
  for (const [id, runIds] of invalidated) {
    await publishDelivery(db, events, id)
    for (const runId of runIds) events.publish({ type: 'run.updated', run: await getRun(db, runId) })
  }
}

export async function getDelivery(db: Executor, parentId: string): Promise<DeliveryDetail> {
  const { row, project } = await findDelivery(db, parentId)
  const taskRows = await db.select().from(tasks).where(eq(tasks.parentId, parentId)).orderBy(asc(tasks.number))
  const edges = await db.select().from(deliveryDependencies)
    .where(or(eq(deliveryDependencies.parentId, parentId), eq(deliveryDependencies.dependsOnParentId, parentId)))
  const syncs = await deliverySyncs(db, [row])
  return { ...toDelivery(row, project, taskRows, edges, syncs.get(row.id) ?? null, parentRefs(project, [row])), tasks: await toTasks(db, project, taskRows.filter(t => !t.deletedAt)), fixes: await deliveryFixRuns(db, parentId) }
}

export async function patchDelivery(db: Executor, parentId: string, input: PatchDeliveryInput, actor: Actor): Promise<Delivery> {
  return db.transaction(async (tx) => {
    // Read the current mode under the same lock used by delivery PR reconciliation.
    const { row } = await findDelivery(tx, parentId)
    const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
    const current = { reviewMode: delivery!.reviewMode, title: delivery!.title, description: richTextToMarkdown(delivery!.description) }
    const changed = (Object.keys(input) as (keyof PatchDeliveryInput)[]).filter(k => input[k] !== undefined && input[k] !== current[k])
    if (changed.includes('reviewMode')) {
      const taskRows = await tx.select({ status: tasks.status, type: tasks.type, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol }).from(tasks).where(eq(tasks.parentId, parentId))
      if (reviewModeLocked(delivery!, taskRows)) throw new ApiFailure(409, { code: 'invalid_input', issues: [{ message: 'The review mode can\'t change once a subtask in the task has submitted work or opened a PR' }] })
    }
    if (changed.length > 0) {
      await tx.update(deliveries).set({ ...(input.reviewMode && { reviewMode: input.reviewMode }), updatedAt: new Date() }).where(eq(deliveries.id, parentId))
      await syncParentContent(tx, parentId, { title: input.title, description: input.description })
      await appendAudit(tx, { projectId: row.projectId, actor }, auditEvent('delivery.updated', { parentId, changed }))
    }
    return loadDelivery(tx, parentId)
  })
}

// What the writer lock says about each delivery, or the stop a human has to clear
async function deliverySyncs(db: Executor, rows: DeliveryRow[]): Promise<Map<string, DeliverySync>> {
  const syncs = new Map<string, DeliverySync>()
  const ids = rows.filter(r => r.branch).map(r => r.id)
  if (ids.length === 0) return syncs
  const active = await db.select({ operation: taskIntegrationOperations }).from(taskIntegrationOperations)
    .where(and(inArray(taskIntegrationOperations.parentId, ids), eq(taskIntegrationOperations.kind, 'rebase'), inArray(taskIntegrationOperations.state, [...ACTIVE_OPERATION_STATES])))
  const working = await db.select({ parentId: runs.parentId, agentId: runs.agentId, name: agents.name, runId: runs.id, runNumber: runs.number }).from(runs).innerJoin(agents, eq(agents.id, runs.agentId))
    .where(and(inArray(runs.parentId, ids), eq(runs.role, 'developer'), inArray(runs.state, [...ACTIVE_RUN_STATES])))
  const developers = new Map(working.map(({ parentId, ...developer }): [string, DeliveryFixDeveloper] => [parentId!, developer]))
  for (const { operation } of active) {
    const asking = operation.fix ? openDecision(operation) : null
    syncs.set(operation.parentId, asking
      ? { state: 'deciding', question: asking.question }
      : operation.fix
        ? { state: 'fixing', fix: operation.fix, reason: operation.fixBrief ?? '', files: operation.conflictFiles ?? [], developer: developers.get(operation.parentId) ?? null, attempts: operation.fixAttempts }
        : { state: 'rebasing' })
  }
  const deferred = await deferredConflicts(db, ids.filter(id => !syncs.has(id)))
  for (const row of rows) {
    const conflict = deferred.get(row.id)
    if (conflict && row.reviewState !== 'merged') syncs.set(row.id, { state: 'conflict_pending', files: conflict.conflictFiles ?? [] })
  }
  for (const row of rows) if (row.syncError) syncs.set(row.id, { state: 'failed', error: row.syncError, fix: active.find(a => a.operation.parentId === row.id)?.operation.fix ?? null })
  return syncs
}

export async function findDelivery(db: Executor, parentId: string): Promise<{ row: DeliveryRow, project: ProjectRow }> {
  // IDs come from URLs; a malformed one is simply unknown
  if (!isUuid(parentId)) throw notFound()
  const [found] = await db.select({ row: deliveries, project: projects }).from(deliveries)
    .innerJoin(projects, eq(projects.id, deliveries.projectId)).where(and(eq(deliveries.id, parentId), isNotNull(deliveries.reviewMode)))
  if (!found) throw notFound()
  return found
}

// A deleted task counts here: its PR may already have merged into the delivery branch
export function reviewModeLocked(delivery: { prNumber: number | null }, taskRows: { status: string, prNumber: number | null, integrationProtocol: number }[]): boolean {
  return delivery.prNumber !== null || taskRows.some(t => t.prNumber !== null || isPrFree(t) || t.status === 'merged')
}

// The refs of listed parents. An unlisted one has none: its sub-task stands alone.
function parentRefs(project: ProjectRow, rows: DeliveryRow[]): Map<string, string> {
  return new Map(rows.flatMap(r => r.number === null ? [] : [[r.id, taskRef(project.prefix, r.number)] as const]))
}

function toDelivery(row: DeliveryRow, project: ProjectRow, taskRows: (CompletionState & { prNumber: number | null, integrationProtocol: number, deletedAt: Date | null })[], edges: { parentId: string, dependsOnParentId: string }[], sync: DeliverySync | null, parents: Map<string, string>): Delivery {
  return {
    id: row.id,
    taskId: listedTaskId(row),
    taskRef: parents.get(row.id) ?? null,
    dependsOn: edges.filter(e => e.parentId === row.id).map(e => e.dependsOnParentId),
    blocks: edges.filter(e => e.dependsOnParentId === row.id).map(e => e.parentId),
    projectId: row.projectId,
    title: row.title,
    description: richTextToMarkdown(row.description),
    reviewMode: row.reviewMode,
    branch: row.branch,
    prNumber: row.prNumber,
    prUrl: row.prNumber ? pullRequestUrl(project.repository, row.prNumber) : null,
    prHeadSha: row.prHeadSha,
    approvedHeadSha: row.approvedHeadSha,
    approvedBaseSha: row.approvedBaseSha,
    reviewState: row.reviewState,
    mergedAt: deliveredAt(row)?.toISOString() ?? null,
    sync,
    reviewModeLocked: reviewModeLocked(row, taskRows),
    ...deliveryCounts(taskRows.map(t => ({ ...t, deleted: t.deletedAt !== null }))),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

// The delivery's whole prerequisite list. Callers have validated the graph; the
// composite keys reject an edge that leaves `projectId`.
export async function replaceDeliveryDependencies(tx: Executor, projectId: string, parentId: string, dependsOn: string[]): Promise<void> {
  await tx.delete(deliveryDependencies).where(and(eq(deliveryDependencies.projectId, projectId), eq(deliveryDependencies.parentId, parentId)))
  if (dependsOn.length) await tx.insert(deliveryDependencies).values([...new Set(dependsOn)].map(id => ({ projectId, parentId, dependsOnParentId: id })))
}

// Serialize graph edits within a project so concurrent requests cannot create a cycle.
export async function setDeliveryDependencies(db: Executor, parentId: string, dependsOn: string[], actor: Actor): Promise<Delivery[]> {
  return db.transaction(async (tx) => {
    const { project } = await findDelivery(tx, parentId)
    await tx.select().from(projects).where(eq(projects.id, project.id)).for('update')
    await checkParentCycles(tx, project, { changedDelivery: { id: parentId, dependsOn } })
    await replaceDeliveryDependencies(tx, project.id, parentId, dependsOn)
    await tx.update(deliveries).set({ updatedAt: new Date() }).where(eq(deliveries.id, parentId))
    await appendAudit(tx, { projectId: project.id, actor }, auditEvent('delivery.updated', { parentId, changed: ['dependsOn'], dependsOn }))
    return listDeliveries(tx, project)
  })
}

// Delivery audit entries store the delivery id in detail, including dependency edits.
export async function listDeliveryHistory(db: Executor, parentId: string) {
  await findDelivery(db, parentId)
  const rows = await db.select().from(auditLog)
    .where(sql`${auditLog.detail}->>'parentId' = ${parentId}`)
    .orderBy(asc(auditLog.createdAt), asc(auditLog.id))
  return toAuditEntries(db, rows)
}

// A delivery PR event as one line, for the Inbox and the delivery's history
export const deliveryEventText = (detail: AuditView) => [deliveryPrEventLabel(detail.event, detail.fix), detail.summary].filter(Boolean).join(': ')

export async function deliveryHistory(db: Executor, parentId: string): Promise<DeliveryHistoryEntry[]> {
  const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, 'delivery.pr'), sql`${auditText('delivery.pr', 'parentId')} = ${parentId}`)).orderBy(asc(auditLog.createdAt), asc(auditLog.id))
  const nameOf = await actorNames(db, rows.map(r => r.actor))
  return rows.map((row) => {
    const detail = readAudit(row.detail)
    const actor = (row.actor.kind === 'agent' && nameOf(row.actor)) || actorLabel(row.actor)
    return { id: String(row.id), at: row.createdAt.toISOString(), actor, event: detail.event ?? '', text: deliveryEventText(detail), detail: row.detail as Record<string, unknown> }
  })
}
