import type { ParentRollup, Task } from '@corral/contracts'
import {
  checkDeliveryDependencies,
  deliveryCounts,
  hasPrToLand,
  isOnBoard,
  isTaskDone,
  markdownToRichText,
  parentHolds,
  parentStage,
  richTextToMarkdown,
  subtaskRefusal,
  taskRef,
  type Actor,
  type ReviewMode
} from '@corral/core'
import { schema, type DeliveryRow, type Executor, type ProjectRow, type TaskRow } from '@corral/db'
import { and, asc, eq, inArray, isNotNull, isNull, max, ne, sql } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { ApiFailure } from './errors.ts'
import { pullRequestUrl, type GitHubClient } from './github.ts'
import { allocateTaskNumber } from './projects.ts'

const { acceptanceCriteria, auditLog, comments, deliveryDependencies, deliveries, runs, taskDependencies, taskDesignPins, taskSubmissions, tasks } = schema

// A task with sub-tasks (D31) is a `tasks` row with status `parent`, and its
// sub-tasks point at it through parentId. The parent's row carries its
// delivery: the branch its sub-tasks land on and that branch's PR, read and
// written through the `deliveries` mapping. One task delivering alone has an
// unlisted parent, a parent row with no number, which people see as that
// task until a second sub-task gives it a number. A task a proposed plan will
// promote carries its delivery before it becomes a parent. A parent never
// takes a run or a transition, so its stage is worked out here on read. Only
// this module reads that encoding.

export const isParent = (task: Pick<TaskRow, 'status'>): boolean => task.status === 'parent'

// Refused on a parent: it has sub-tasks, not work of its own (D31)
export function refuseOnParent(task: Pick<TaskRow, 'status'>, what: string): void {
  if (isParent(task)) throw new ApiFailure(409, { code: 'conflict', constraint: `parent_task_${what}` })
}

// The task people see for a delivery: its parent, or the task a proposed plan
// will promote. Null for an unlisted parent, whose one sub-task stands alone.
export const listedTaskId = (delivery: Pick<DeliveryRow, 'id' | 'number'>): string | null => delivery.number === null ? null : delivery.id

// The delivery for a task about to gain subtasks, which it carries from now
// on, or an unlisted parent for a plan's new one. Returns the parent's ID.
export async function createDelivery(tx: Executor, project: ProjectRow, record: { taskId: string | null, title: string, description: string, priority?: TaskRow['priority'], reviewMode?: ReviewMode | undefined }, actor: Actor): Promise<string> {
  const reviewMode = record.reviewMode ?? project.defaultReviewMode
  if (record.taskId) {
    await tx.update(tasks).set({ deliveryReviewMode: reviewMode, deliveryUpdatedAt: new Date() }).where(eq(tasks.id, record.taskId))
    return record.taskId
  }
  const [row] = await tx.insert(tasks).values({
    projectId: project.id, number: null, title: record.title, description: record.description.trim() ? markdownToRichText(record.description) : null,
    status: 'parent', type: 'task', ...(record.priority && { priority: record.priority }),
    deliveryReviewMode: reviewMode, deliveryUpdatedAt: new Date(), createdBy: actor
  }).returning({ id: tasks.id })
  return row!.id
}

// An unlisted parent gets its number, and people see it from now on
async function listParent(tx: Executor, delivery: DeliveryRow, actor: Actor): Promise<void> {
  const number = await allocateTaskNumber(tx, delivery.projectId)
  await tx.update(tasks).set({ number, updatedAt: new Date() }).where(eq(tasks.id, delivery.id))
  await appendAudit(tx, { projectId: delivery.projectId, taskId: delivery.id, actor }, auditEvent('task.created', { number }))
}

// A single unit of work stays one task (D31): a delivery's parent is listed
// with its second task, so Corral's own fix tasks list the parent of a
// one-task delivery too
export async function ensureParent(tx: Executor, parentId: string, actor: Actor): Promise<void> {
  const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
  if (!delivery || listedTaskId(delivery)) return
  const live = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).limit(2)
  if (live.length >= 2) await listParent(tx, delivery, actor)
}

// What people wrote on a parent outlives a plan that drops or shrinks it
async function hasComments(tx: Executor, taskId: string): Promise<boolean> {
  const [comment] = await tx.select({ id: comments.id }).from(comments).where(eq(comments.taskId, taskId)).limit(1)
  return Boolean(comment)
}

// Deleting a parent keeps the row once anything happened to it besides being created
async function hasHistory(tx: Executor, taskId: string): Promise<boolean> {
  if (await hasComments(tx, taskId)) return true
  const [entry] = await tx.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.taskId, taskId), ne(auditLog.action, 'task.created'))).limit(1)
  return Boolean(entry)
}

// A delivery the plan dropped takes its parent with it, unless a listed parent
// has comments, which leaves it for people to delete. A task the plan would
// have promoted stays as it was, unless it was the plan's own Draft.
export async function deleteDeliveryWithParent(tx: Executor, parentId: string): Promise<void> {
  const [row] = await tx.select({ status: tasks.status, number: tasks.number }).from(tasks).where(eq(tasks.id, parentId))
  if (!row) return
  if (isParent(row)) {
    if (row.number !== null && await hasComments(tx, parentId)) return
    await tx.delete(tasks).where(eq(tasks.id, parentId))
  } else if (row.status === 'draft') {
    await tx.delete(tasks).where(eq(tasks.id, parentId))
  } else {
    await tx.update(tasks).set({ deliveryReviewMode: null, deliveryUpdatedAt: null }).where(eq(tasks.id, parentId))
  }
}

// A plan that shrinks an unstarted delivery to one task has no parent left to show
export async function collapseUnstartedParent(tx: Executor, parentId: string): Promise<void> {
  const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
  if (!delivery || delivery.status !== 'parent' || !listedTaskId(delivery) || delivery.branch) return
  const live = await tx.select({ status: tasks.status }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).limit(2)
  if (live.length !== 1 || live[0]!.status !== 'draft' || await hasComments(tx, parentId)) return
  await tx.update(tasks).set({ number: null, updatedAt: new Date() }).where(eq(tasks.id, parentId))
}

async function requireEmptyParent(db: Executor, task: TaskRow) {
  const [sub] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, task.id), isNull(tasks.deletedAt))).limit(1)
  if (sub) throw new ApiFailure(409, { code: 'conflict', constraint: 'parent_has_subtasks' })
  if (task.deliveryPrNumber !== null) {
    throw new ApiFailure(409, { code: 'conflict', constraint: `This task opened PR #${task.deliveryPrNumber} and cannot be deleted. Review the PR on GitHub.` })
  }
  if (task.deliveryReviewState === 'merged') throw new ApiFailure(409, { code: 'conflict', constraint: 'parent_delivered' })
}

export type CheckedDelivery = { defaultBranch: string, branch: string }

// taskBase creates a branch at the target tip before any work lands. Check
// GitHub outside the transaction, then bind the result to the locked row.
export async function checkParentDeletion(db: Executor, github: GitHubClient, project: ProjectRow, task: TaskRow): Promise<CheckedDelivery | null> {
  const branch = task.deliveryBranch
  if (!isParent(task) || !branch) return null
  await requireEmptyParent(db, task)
  const { repository, defaultBranch } = project
  if (branch === defaultBranch) throw new ApiFailure(409, { code: 'conflict', constraint: 'cannot_delete_target_branch' })
  try {
    const head = await github.branchHead(repository, branch)
    // A 404 can also mean the runner lost access to a private repository.
    // Trust a missing ref only if the same API can still read the target.
    if (!head && !await github.branchHead(repository, defaultBranch)) throw new Error('Target branch is unreadable')
    // How many commits on the task branch are missing from the target?
    if (head && await github.behindBy(repository, head, defaultBranch) !== 0) {
      throw new ApiFailure(409, { code: 'conflict', constraint: `${branch} has unmerged work. Save the work and delete the branch first.` })
    }
    return { defaultBranch, branch }
  } catch (error) {
    if (error instanceof ApiFailure) throw error
    throw new ApiFailure(409, { code: 'conflict', constraint: 'Could not verify the task branch on GitHub. Check access and retry.' })
  }
}

// Deleting a parent (D10 "Deleting", D31): it goes once it has nothing left,
// so its sub-tasks are deleted first, and never with unmerged work on its
// branch. Returns whether the row is kept: for its history, or because a
// soft-deleted sub-task that submitted commits still belongs to it
// (tasks_integration_protocol). Null for any other task.
export async function parentDeletion(tx: Executor, task: TaskRow, defaultBranch: string, checked?: CheckedDelivery | null): Promise<{ keepRow: boolean } | null> {
  if (!isParent(task)) return null
  await requireEmptyParent(tx, task)
  if (task.deliveryBranch !== (checked?.branch ?? null) || (checked && checked.defaultBranch !== defaultBranch)) {
    throw new ApiFailure(409, { code: 'conflict', constraint: 'Task branch changed. Retry deletion.' })
  }
  const [kept] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, task.id), sql`${tasks.integrationProtocol} > 0`)).limit(1)
  return { keepRow: Boolean(kept) || await hasHistory(tx, task.id) }
}

// A plan's title, description and priority for a parent. Its rich text
// changes only if the Markdown really does, so a plan repeating it doesn't
// flatten it, and a task a plan will promote stays as it is.
export async function syncParentContent(tx: Executor, parentId: string, content: { title?: string | undefined, description?: string | undefined, priority?: TaskRow['priority'] | undefined }): Promise<void> {
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, parentId))
  if (!task || !isParent(task)) return
  const text = content.description
  const patch = {
    ...(content.title !== undefined && content.title !== task.title && { title: content.title }),
    ...(text !== undefined && text !== richTextToMarkdown(task.description) && { description: text.trim() ? markdownToRichText(text) : null }),
    ...(content.priority !== undefined && content.priority !== task.priority && { priority: content.priority })
  }
  if (Object.keys(patch).length === 0) return
  await tx.update(tasks).set({ ...patch, updatedAt: new Date() }).where(eq(tasks.id, task.id))
}

// A cycle can run through a parent, which waits on its sub-tasks and its
// delivery record: task edges, parent edges and sub-tasks are one graph (D31).
// `changed` holds task edges this write is about to replace, `changedDelivery` a
// parent's, and `promoting` tasks about to become parents.
export async function checkParentCycles(tx: Executor, project: Pick<ProjectRow, 'id'>, options: { changed?: ReadonlyMap<string, readonly string[]>, changedDelivery?: { id: string, dependsOn: readonly string[] }, promoting?: ReadonlySet<string> } = {}): Promise<void> {
  const { changed = new Map(), changedDelivery, promoting = new Set() } = options
  const [rows, edges, parentEdges, projectDeliveries] = await Promise.all([
    tx.select({ id: tasks.id, parentId: tasks.parentId, status: tasks.status, type: tasks.type, mode: tasks.deliveryReviewMode }).from(tasks)
      .where(and(eq(tasks.projectId, project.id), isNull(tasks.deletedAt))),
    tx.select({ taskId: taskDependencies.taskId, dependsOnId: taskDependencies.dependsOnId }).from(taskDependencies).where(eq(taskDependencies.projectId, project.id)),
    tx.select().from(deliveryDependencies).where(eq(deliveryDependencies.projectId, project.id)),
    tx.select({ id: deliveries.id, title: deliveries.title }).from(deliveries).where(and(eq(deliveries.projectId, project.id), isNotNull(deliveries.reviewMode)))
  ])
  const dependsOn = Map.groupBy(edges, e => e.taskId)
  const deliveryGraph = new Map(projectDeliveries.map(e => [e.id, parentEdges.filter(d => d.parentId === e.id).map(d => d.dependsOnParentId)]))
  if (changedDelivery) deliveryGraph.set(changedDelivery.id, [...new Set(changedDelivery.dependsOn)])
  const problems = checkDeliveryDependencies(
    deliveryGraph,
    rows.map(({ mode, ...t }) => ({
      ...t,
      parentOf: (isParent(t) || promoting.has(t.id)) && mode !== null ? t.id : null,
      dependsOn: changed.get(t.id) ?? (dependsOn.get(t.id) ?? []).map(e => e.dependsOnId)
    })),
    new Map(projectDeliveries.map(e => [e.id, e.title]))
  )
  if (problems.length > 0) throw new ApiFailure(400, { code: 'invalid_input', issues: problems.map(p => ({ message: `Dependency cycle or deadlock: ${p.deliveries.join(' → ') || 'a subtask waits on the task it belongs to'}` })) })
}

// Why a task can't gain sub-tasks, or null when it can (D31): nobody has
// started it, and nothing else depends on it staying a single task
export async function promotionRefusal(db: Executor, task: TaskRow): Promise<string | null> {
  const refusal = subtaskRefusal({ ...task, leased: task.leaseRunId !== null })
  if (refusal) return refusal
  const [run] = await db.select({ id: runs.id }).from(runs).where(eq(runs.taskId, task.id)).limit(1)
  const [submission] = await db.select({ id: taskSubmissions.id }).from(taskSubmissions).where(eq(taskSubmissions.taskId, task.id)).limit(1)
  if (run || submission || task.leaseEpoch > 0 || task.branch !== null || task.prNumber !== null) return 'Work on this task has already started. Add a separate follow-up task instead.'
  const [pin] = await db.select({ taskId: taskDesignPins.taskId }).from(taskDesignPins).where(eq(taskDesignPins.taskId, task.id)).limit(1)
  if (pin) return 'A task pinned to a design can\'t gain subtasks.'
  return null
}

// Moves a task's work onto `firstSub` and makes it a parent. It keeps its ref,
// comments and attachments; its criteria, dependencies, human review and pause
// move, so promotion lowers no gate.
export async function promoteToParent(tx: Executor, project: ProjectRow, task: TaskRow, firstSub: string, actor: Actor): Promise<void> {
  const refusal = await promotionRefusal(tx, task)
  if (refusal) throw new ApiFailure(409, { code: 'invalid_input', issues: [{ message: refusal }] })
  const [{ moved } = { moved: 0 }] = await tx.select({ moved: max(acceptanceCriteria.position) }).from(acceptanceCriteria).where(eq(acceptanceCriteria.taskId, firstSub))
  await tx.update(acceptanceCriteria).set({ taskId: firstSub, position: sql`${acceptanceCriteria.position} + ${(moved ?? -1) + 1}`, updatedAt: new Date() }).where(eq(acceptanceCriteria.taskId, task.id))
  // The sub-task may already wait on the same work
  const edges = await tx.delete(taskDependencies).where(eq(taskDependencies.taskId, task.id)).returning()
  const moving = edges.filter(e => e.dependsOnId !== firstSub)
  if (moving.length > 0) await tx.insert(taskDependencies).values(moving.map(e => ({ projectId: e.projectId, taskId: firstSub, dependsOnId: e.dependsOnId }))).onConflictDoNothing()
  if (task.humanReview || task.paused) await tx.update(tasks).set({ ...task.humanReview && { humanReview: true }, ...task.paused && { paused: true } }).where(eq(tasks.id, firstSub))
  await tx.update(tasks).set({ status: 'parent', humanReview: false, paused: false, statusReason: null, updatedAt: new Date() }).where(eq(tasks.id, task.id))
  await appendAudit(tx, { projectId: task.projectId, taskId: task.id, actor }, auditEvent('task.promoted', { firstSub, from: task.status }))
  await checkParentCycles(tx, project)
}

// The board of a task with subtasks: its live subtasks past Draft and Backlog
export async function deliveryBoard(db: Executor, parentId: string): Promise<TaskRow[]> {
  const rows = await db.select().from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).orderBy(asc(tasks.number))
  return rows.filter(t => isOnBoard(t.status))
}

// When a parent landed. updatedAt moves with any edit, so a merged row with no
// time of its own uses when it began, and sorts the same every time.
export const deliveredAt = (delivery: Pick<DeliveryRow, 'mergedAt' | 'reviewState' | 'createdAt'>): Date | null => delivery.mergedAt ?? (delivery.reviewState === 'merged' ? delivery.createdAt : null)

// A parent with no PR to merge is delivered by its last sub-task landing
export async function markDelivered(db: Executor, parentId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
    if (!delivery || deliveredAt(delivery) || hasPrToLand(delivery)) return
    const live = await tx.select({ status: tasks.status, type: tasks.type }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt)))
    if (live.length > 0 && !parentHolds(delivery, live)) await tx.update(deliveries).set({ mergedAt: new Date(), updatedAt: new Date() }).where(eq(deliveries.id, parentId))
  })
}

// Tasks that wait on a parent, once its delivery is done
export async function parentDependents(db: Executor, parentId: string): Promise<string[]> {
  return (await db.select({ id: taskDependencies.taskId }).from(taskDependencies)
    .where(eq(taskDependencies.dependsOnId, parentId))).map(t => t.id)
}

interface ParentFacts {
  // Rollups by parent task ID
  rollups: Map<string, ParentRollup>
  // What a parent shows of its delivery
  delivery: Map<string, Pick<Task, 'pr' | 'mergeCommitSha' | 'mergedAt' | 'branch'>>
  // Listed parents by ID, for their sub-tasks. An unlisted parent's one
  // sub-task stands alone.
  parents: Map<string, NonNullable<Task['parentTask']>>
}

export async function parentFacts(db: Executor, project: { prefix: string, repository: string }, rows: Pick<TaskRow, 'id' | 'status' | 'parentId'>[]): Promise<ParentFacts> {
  const ownIds = rows.filter(isParent).map(r => r.id)
  const parentIds = [...new Set(rows.flatMap(r => r.parentId ? [r.parentId] : []))]
  const facts: ParentFacts = { rollups: new Map(), delivery: new Map(), parents: new Map() }
  const [found, parents] = await Promise.all([
    parentIds.length > 0
      ? db.select({ id: tasks.id, number: tasks.number, title: tasks.title }).from(tasks)
          .where(and(inArray(tasks.id, parentIds), isNotNull(tasks.number), isNull(tasks.deletedAt)))
      : [],
    ownIds.length > 0
      ? db.select().from(deliveries).where(inArray(deliveries.id, ownIds))
      : []
  ])
  for (const { id, number, title } of found) facts.parents.set(id, { id, ref: taskRef(project.prefix, number!), title })
  if (parents.length === 0) return facts
  const subs = await db.select({ started: sql<boolean>`${tasks.leaseEpoch} > 0`, parentId: tasks.parentId, status: tasks.status, type: tasks.type, deletedAt: tasks.deletedAt })
    .from(tasks).where(and(inArray(tasks.parentId, parents.map(d => d.id)), isNull(tasks.deletedAt)))
  const subsOf = Map.groupBy(subs, s => s.parentId!)
  for (const delivery of parents) {
    const live = subsOf.get(delivery.id) ?? []
    const counted = live.filter(t => isOnBoard(t.status))
    const counts = { reviewMode: delivery.reviewMode, branch: delivery.branch, reviewState: delivery.reviewState, ...deliveryCounts(live) }
    facts.rollups.set(delivery.id, {
      parentId: delivery.id,
      stage: parentStage(counts, counted),
      reviewMode: delivery.reviewMode,
      done: live.filter(isTaskDone).length,
      total: live.length,
      planned: counted.length > 0,
      drafting: live.length > 0 && live.every(t => t.status === 'draft')
    })
    facts.delivery.set(delivery.id, {
      pr: delivery.prNumber ? { number: delivery.prNumber, url: pullRequestUrl(project.repository, delivery.prNumber) } : null,
      mergeCommitSha: delivery.mergeCommitSha,
      mergedAt: deliveredAt(delivery)?.toISOString() ?? null,
      branch: delivery.branch
    })
  }
  return facts
}
