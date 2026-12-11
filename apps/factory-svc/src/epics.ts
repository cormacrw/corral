import { epicPrEventLabel, type Epic, type EpicDetail, type EpicFixDeveloper, type EpicHistoryEntry, type EpicSync, type PatchEpicInput } from '@corral/contracts'
import { ACTIVE_OPERATION_STATES, ACTIVE_RUN_STATES, actorLabel, deliveryCounts, isPrFree, isUuid, taskRef, type Actor, type CompletionState } from '@corral/core'
import { schema, type Executor, type EpicRow, type ProjectRow } from '@corral/db'
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { actorNames } from './actor-names.ts'
import { appendAudit, auditEvent, auditText, readAudit, toAuditEntries, type AuditView } from './audit.ts'
import { epicFixRuns } from './epic-fixes.ts'
import { ApiFailure, notFound } from './errors.ts'
import type { InvalidatedEpics } from './epic-review-state.ts'
import type { EventBus } from './events.ts'
import { pullRequestUrl } from './github.ts'
import { getRun } from './runs.ts'
import { deferredConflicts, openDecision } from './operations.ts'
import { checkParentCycles, deliveredAt, syncParentContent } from './parents.ts'
import { toTasks } from './task-views.ts'

const { agents, auditLog, epics, epicDependencies, runs, taskIntegrationOperations, projects, tasks } = schema

// Epics group a plan's tasks (D9). Counts leave out Drafts and Backlog tasks, which aren't on
// the board yet; the detail includes them so the canvas shows the whole plan.
export async function listEpics(db: Executor, project: ProjectRow): Promise<Epic[]> {
  const rows = await db.select().from(epics).where(eq(epics.projectId, project.id)).orderBy(asc(epics.createdAt))
  if (rows.length === 0) return []
  const ids = rows.map(r => r.id)
  const [taskRows, edges] = await Promise.all([
    db.select({ epicId: tasks.epicId, status: tasks.status, type: tasks.type, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol, deletedAt: tasks.deletedAt }).from(tasks)
      .where(and(eq(tasks.projectId, project.id), isNotNull(tasks.epicId))),
    db.select().from(epicDependencies).where(or(inArray(epicDependencies.epicId, ids), inArray(epicDependencies.dependsOnEpicId, ids)))
  ])
  const tasksOf = Map.groupBy(taskRows, t => t.epicId!)
  const dependsOn = Map.groupBy(edges, e => e.epicId)
  const blocks = Map.groupBy(edges, e => e.dependsOnEpicId)
  const syncs = await epicSyncs(db, rows)
  const parents = await parentRefs(db, project, rows)
  return rows.map(row => toEpic(row, project, tasksOf.get(row.id) ?? [], [...dependsOn.get(row.id) ?? [], ...blocks.get(row.id) ?? []], syncs.get(row.id) ?? null, parents))
}

// An epic without its tasks: what `epic.updated` carries and PATCH returns
export async function loadEpic(db: Executor, epicId: string): Promise<Epic> {
  const { row, project } = await findEpic(db, epicId)
  const [taskRows, edges, syncs] = await Promise.all([
    db.select({ status: tasks.status, type: tasks.type, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol, deletedAt: tasks.deletedAt }).from(tasks).where(eq(tasks.epicId, epicId)),
    db.select().from(epicDependencies).where(or(eq(epicDependencies.epicId, epicId), eq(epicDependencies.dependsOnEpicId, epicId))),
    epicSyncs(db, [row])
  ])
  return toEpic(row, project, taskRows, edges, syncs.get(row.id) ?? null, await parentRefs(db, project, [row]))
}

// `epic.updated` carries the epic without its tasks
export async function publishEpic(db: Executor, events: EventBus, epicId: string): Promise<void> {
  events.publish({ type: 'epic.updated', epic: await loadEpic(db, epicId) })
}

// Runs a write that may invalidate epics' reviews, then publishes those
// epics once it has committed. Not for a write inside another transaction.
export async function withInvalidatedEpics<T>(db: Executor, events: EventBus, write: (invalidated: InvalidatedEpics) => Promise<T>): Promise<T> {
  const invalidated: InvalidatedEpics = new Map()
  const result = await write(invalidated)
  await publishInvalidatedEpics(db, events, invalidated)
  return result
}

// Flush only after the enclosing transaction commits, never from a savepoint.
export async function publishInvalidatedEpics(db: Executor, events: EventBus, invalidated: InvalidatedEpics): Promise<void> {
  for (const [id, runIds] of invalidated) {
    await publishEpic(db, events, id)
    for (const runId of runIds) events.publish({ type: 'run.updated', run: await getRun(db, runId) })
  }
}

export async function getEpic(db: Executor, epicId: string): Promise<EpicDetail> {
  const { row, project } = await findEpic(db, epicId)
  const taskRows = await db.select().from(tasks).where(eq(tasks.epicId, epicId)).orderBy(asc(tasks.number))
  const edges = await db.select().from(epicDependencies)
    .where(or(eq(epicDependencies.epicId, epicId), eq(epicDependencies.dependsOnEpicId, epicId)))
  const syncs = await epicSyncs(db, [row])
  return { ...toEpic(row, project, taskRows, edges, syncs.get(row.id) ?? null, await parentRefs(db, project, [row])), tasks: await toTasks(db, project, taskRows.filter(t => !t.deletedAt)), fixes: await epicFixRuns(db, epicId) }
}

export async function patchEpic(db: Executor, epicId: string, input: PatchEpicInput, actor: Actor): Promise<Epic> {
  return db.transaction(async (tx) => {
    // Read the current mode under the same lock used by epic PR reconciliation.
    const { row } = await findEpic(tx, epicId)
    const [epic] = await tx.select().from(epics).where(eq(epics.id, epicId)).for('update')
    const changed = (Object.keys(input) as (keyof PatchEpicInput)[]).filter(k => input[k] !== undefined && input[k] !== epic![k])
    if (changed.includes('reviewMode')) {
      const taskRows = await tx.select({ status: tasks.status, type: tasks.type, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol }).from(tasks).where(eq(tasks.epicId, epicId))
      if (reviewModeLocked(epic!, taskRows)) throw new ApiFailure(409, { code: 'invalid_input', issues: [{ message: 'The review mode can\'t change once a subtask in the task has submitted work or opened a PR' }] })
    }
    if (changed.length > 0) {
      await tx.update(epics).set({ ...input, updatedAt: new Date() }).where(eq(epics.id, epicId))
      await syncParentContent(tx, epicId, { title: input.title, description: input.description })
      await appendAudit(tx, { projectId: row.projectId, actor }, auditEvent('epic.updated', { epicId, changed }))
    }
    return loadEpic(tx, epicId)
  })
}

// What the writer lock says about each epic, or the stop a human has to clear
async function epicSyncs(db: Executor, rows: EpicRow[]): Promise<Map<string, EpicSync>> {
  const syncs = new Map<string, EpicSync>()
  const ids = rows.filter(r => r.branch).map(r => r.id)
  if (ids.length === 0) return syncs
  const active = await db.select({ operation: taskIntegrationOperations }).from(taskIntegrationOperations)
    .where(and(inArray(taskIntegrationOperations.epicId, ids), eq(taskIntegrationOperations.kind, 'rebase'), inArray(taskIntegrationOperations.state, [...ACTIVE_OPERATION_STATES])))
  const working = await db.select({ epicId: runs.epicId, agentId: runs.agentId, name: agents.name, runId: runs.id, runNumber: runs.number }).from(runs).innerJoin(agents, eq(agents.id, runs.agentId))
    .where(and(inArray(runs.epicId, ids), eq(runs.role, 'developer'), inArray(runs.state, [...ACTIVE_RUN_STATES])))
  const developers = new Map(working.map(({ epicId, ...developer }): [string, EpicFixDeveloper] => [epicId!, developer]))
  for (const { operation } of active) {
    const asking = operation.fix ? openDecision(operation) : null
    syncs.set(operation.epicId, asking
      ? { state: 'deciding', question: asking.question }
      : operation.fix
        ? { state: 'fixing', fix: operation.fix, reason: operation.fixBrief ?? '', files: operation.conflictFiles ?? [], developer: developers.get(operation.epicId) ?? null, attempts: operation.fixAttempts }
        : { state: 'rebasing' })
  }
  const deferred = await deferredConflicts(db, ids.filter(id => !syncs.has(id)))
  for (const row of rows) {
    const conflict = deferred.get(row.id)
    if (conflict && row.reviewState !== 'merged') syncs.set(row.id, { state: 'conflict_pending', files: conflict.conflictFiles ?? [] })
  }
  for (const row of rows) if (row.syncError) syncs.set(row.id, { state: 'failed', error: row.syncError, fix: active.find(a => a.operation.epicId === row.id)?.operation.fix ?? null })
  return syncs
}

export async function findEpic(db: Executor, epicId: string): Promise<{ row: EpicRow, project: ProjectRow }> {
  // IDs come from URLs; a malformed one is simply unknown
  if (!isUuid(epicId)) throw notFound()
  const [found] = await db.select({ row: epics, project: projects }).from(epics)
    .innerJoin(projects, eq(projects.id, epics.projectId)).where(eq(epics.id, epicId))
  if (!found) throw notFound()
  return found
}

// A deleted task counts here: its PR may already have merged into the epic branch
export function reviewModeLocked(epic: { prNumber: number | null }, taskRows: { status: string, prNumber: number | null, integrationProtocol: number }[]): boolean {
  return epic.prNumber !== null || taskRows.some(t => t.prNumber !== null || isPrFree(t) || t.status === 'merged')
}

async function parentRefs(db: Executor, project: ProjectRow, rows: EpicRow[]): Promise<Map<string, string>> {
  const ids = rows.flatMap(r => r.taskId ? [r.taskId] : [])
  if (ids.length === 0) return new Map()
  const found = await db.select({ id: tasks.id, number: tasks.number }).from(tasks).where(inArray(tasks.id, ids))
  return new Map(found.map(t => [t.id, taskRef(project.prefix, t.number)]))
}

function toEpic(row: EpicRow, project: ProjectRow, taskRows: (CompletionState & { prNumber: number | null, integrationProtocol: number, deletedAt: Date | null })[], edges: { epicId: string, dependsOnEpicId: string }[], sync: EpicSync | null, parents: Map<string, string>): Epic {
  return {
    id: row.id,
    taskId: row.taskId,
    taskRef: row.taskId ? parents.get(row.taskId) ?? null : null,
    dependsOn: edges.filter(e => e.epicId === row.id).map(e => e.dependsOnEpicId),
    blocks: edges.filter(e => e.dependsOnEpicId === row.id).map(e => e.epicId),
    projectId: row.projectId,
    title: row.title,
    description: row.description,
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

// The epic's whole prerequisite list. Callers have validated the graph; the
// composite keys reject an edge that leaves `projectId`.
export async function replaceEpicDependencies(tx: Executor, projectId: string, epicId: string, dependsOn: string[]): Promise<void> {
  await tx.delete(epicDependencies).where(and(eq(epicDependencies.projectId, projectId), eq(epicDependencies.epicId, epicId)))
  if (dependsOn.length) await tx.insert(epicDependencies).values([...new Set(dependsOn)].map(id => ({ projectId, epicId, dependsOnEpicId: id })))
}

// Serialize graph edits within a project so concurrent requests cannot create a cycle.
export async function setEpicDependencies(db: Executor, epicId: string, dependsOn: string[], actor: Actor): Promise<Epic[]> {
  return db.transaction(async (tx) => {
    const { project } = await findEpic(tx, epicId)
    await tx.select().from(projects).where(eq(projects.id, project.id)).for('update')
    await checkParentCycles(tx, project, { changedEpic: { id: epicId, dependsOn } })
    await replaceEpicDependencies(tx, project.id, epicId, dependsOn)
    await tx.update(epics).set({ updatedAt: new Date() }).where(eq(epics.id, epicId))
    await appendAudit(tx, { projectId: project.id, actor }, auditEvent('epic.updated', { epicId, changed: ['dependsOn'], dependsOn }))
    return listEpics(tx, project)
  })
}

// Epic audit entries store the epic id in detail, including dependency edits.
export async function listEpicHistory(db: Executor, epicId: string) {
  await findEpic(db, epicId)
  const rows = await db.select().from(auditLog)
    .where(sql`${auditLog.detail}->>'epicId' = ${epicId}`)
    .orderBy(asc(auditLog.createdAt), asc(auditLog.id))
  return toAuditEntries(db, rows)
}

// An epic PR event as one line, for the Inbox and the epic's history
export const epicEventText = (detail: AuditView) => [epicPrEventLabel(detail.event, detail.fix), detail.summary].filter(Boolean).join(': ')

export async function epicHistory(db: Executor, epicId: string): Promise<EpicHistoryEntry[]> {
  const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, 'epic.pr'), sql`${auditText('epic.pr', 'epicId')} = ${epicId}`)).orderBy(asc(auditLog.createdAt), asc(auditLog.id))
  const nameOf = await actorNames(db, rows.map(r => r.actor))
  return rows.map((row) => {
    const detail = readAudit(row.detail)
    const actor = (row.actor.kind === 'agent' && nameOf(row.actor)) || actorLabel(row.actor)
    return { id: String(row.id), at: row.createdAt.toISOString(), actor, event: detail.event ?? '', text: epicEventText(detail), detail: row.detail as Record<string, unknown> }
  })
}
