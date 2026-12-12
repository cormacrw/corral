import type { DeliveryConflictItem, DeliveryPrEvent, DeliveryReviewItem, InboxSince } from '@corral/contracts'
import { ACTIVE_OPERATION_STATES, boardComplete, isOnBoard, type DeliveryRebaseDecision } from '@corral/core'
import { schema, type DeliveryRow, type Executor, type ProjectRow, type TaskRow } from '@corral/db'
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { auditText, readAudit } from './audit.ts'
import { listCommentsFor } from './comments.ts'
import { boardsWithEvidence, CHANGES_EVENT, listDeliveryRoundsFor, REVIEW_FAILED, type DeliveryBoard } from './delivery-review.ts'
import { pullRequestUrl, treeUrl } from './github.ts'
import { fileArtifacts, workNotes } from './inbox-changes.ts'
import { arrivalKey, storedMessages, withMessages, type PreparedItem } from './inbox-message.ts'
import { openDecision, rebasingDeliveries } from './operations.ts'
import { projectTag } from './projects.ts'

// The Inbox items for tasks with subtasks: an integration-approved PR waiting
// on the human, and a rebase or fix that needs them

const { agents, auditLog, deliveries, projects, runs, taskIntegrationOperations: operations, tasks } = schema

// The events an Inbox item for a delivery can arrive by, and the one it compares
// its changes against
const ARRIVAL_EVENTS: Record<'delivery_review' | 'delivery_conflict', readonly string[]> = {
  delivery_review: ['approved', 'merge_refused', 'review_failed'] satisfies readonly DeliveryPrEvent[],
  delivery_conflict: ['conflict', 'decision_requested', 'sync_failed'] satisfies readonly DeliveryPrEvent[]
}

// Each delivery's Inbox-relevant audit entries, newest first
async function deliveryEntries(db: Executor, parentIds: string[]) {
  if (parentIds.length === 0) return new Map<string, { id: number, event: string | null, detail: unknown, createdAt: Date }[]>()
  const parentId = auditText('delivery.pr', 'parentId')
  const event = auditText('delivery.pr', 'event')
  const rows = await db.select({ id: auditLog.id, parentId, event, detail: auditLog.detail, createdAt: auditLog.createdAt }).from(auditLog)
    .where(and(eq(auditLog.action, 'delivery.pr'), inArray(parentId, parentIds), inArray(event, [...ARRIVAL_EVENTS.delivery_review, ...ARRIVAL_EVENTS.delivery_conflict, CHANGES_EVENT])))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
  return Map.groupBy(rows, r => r.parentId!)
}

type DeliveryEntry = NonNullable<ReturnType<Awaited<ReturnType<typeof deliveryEntries>>['get']>>[number]

// What's new on a delivery since the human last requested changes on its PR
// (design/inbox.md). Each task's files and notes are labelled with the task.
function deliveryChanges(entries: DeliveryEntry[], board: DeliveryBoard, comments: Awaited<ReturnType<typeof listCommentsFor>>) {
  const action = entries.find(e => e.event === CHANGES_EVENT)
  const at = action?.createdAt.toISOString() ?? null
  const newArtifacts = board.flatMap(({ task, evidence }) => fileArtifacts(evidence, at, task.ref))
  if (!action || !at) return { since: null, newArtifacts }
  const notes = board.flatMap(({ task }) => workNotes(comments.get(task.id) ?? [], at, task.ref))
  // Snapshot the request's tasks, even if later renamed or removed. Older
  // audit records have no links; never guess them from a title or timestamp.
  const fixTasks = readAudit(action.detail).fixTasks ?? []
  const since: InboxSince = { at, text: readAudit(action.detail).summary || null, notes: notes.sort((a, b) => a.at.localeCompare(b.at)), fixTasks }
  return { since, newArtifacts }
}

// The deliveries waiting on the human: an integration-approved PR on a complete
// board, a fix's question, or recovery that stopped. Everything that decides membership is here, so the
// Inbox and its count agree. Editing a delivery while it waits does not
// constitute a new arrival.
async function waitingDeliveries(db: Executor, parentId?: string) {
  // A delivery fix's question, on a delivery that may have no PR yet (D29)
  const asking = await db.select().from(operations).where(and(isNotNull(operations.fix), inArray(operations.state, [...ACTIVE_OPERATION_STATES]), parentId ? eq(operations.parentId, parentId) : undefined))
  const decisionOf = new Map(asking.flatMap((o): [string, DeliveryRebaseDecision][] => {
    const decision = openDecision(o)
    return decision ? [[o.parentId, decision]] : []
  }))
  const fixOf = new Map(asking.map(o => [o.parentId, o.fix]))
  const rows = await db.select({ delivery: deliveries, project: projects }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId))
    .where(and(or(eq(deliveries.reviewState, 'human_review'), isNotNull(deliveries.syncError), decisionOf.size ? inArray(deliveries.id, [...decisionOf.keys()]) : undefined), parentId ? eq(deliveries.id, parentId) : undefined))
  const open = rows.filter(({ delivery }) => delivery.reviewState !== 'merged' && (decisionOf.has(delivery.id) || delivery.syncError || (delivery.prNumber && delivery.prHeadSha)))
  if (open.length === 0) return []
  const ids = open.map(r => r.delivery.id)
  const [boardRows, approvals, failures, rebasing] = await Promise.all([
    db.select().from(tasks).where(and(inArray(tasks.parentId, ids), isNull(tasks.deletedAt))).orderBy(asc(tasks.number)),
    // Not tied to the head: a merge GitHub refused comes back here after a clean rebase
    db.selectDistinctOn([runs.parentId], { parentId: runs.parentId, summary: runs.summary, agent: agents.name }).from(runs).innerJoin(agents, eq(agents.id, runs.agentId))
      .where(and(inArray(runs.parentId, ids), eq(runs.outcome, 'approved'))).orderBy(runs.parentId, desc(runs.number)),
    // Why integration review gave up, if it did
    db.select({ parentId: auditText('delivery.pr', 'parentId'), headSha: sql<string | null>`${auditLog.detail}->>'headSha'`, detail: auditLog.detail }).from(auditLog)
      .where(and(eq(auditLog.action, 'delivery.pr'), inArray(auditText('delivery.pr', 'parentId'), ids), sql`${auditText('delivery.pr', 'event')} = 'review_failed'`))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id)),
    rebasingDeliveries(db, ids)
  ])
  const boards = Map.groupBy(boardRows.filter(t => isOnBoard(t.status)), t => t.parentId!)
  const approvalOf = new Map(approvals.map(a => [a.parentId, a]))
  return open.flatMap(({ delivery, project }): { delivery: DeliveryRow, project: ProjectRow, board: TaskRow[], review: { parentId: string | null, summary: string | null, agent: string } | undefined, failure: string | null, decision: DeliveryRebaseDecision | null, stopped: DeliveryConflictItem['stopped'] | null }[] => {
    const board = boards.get(delivery.id) ?? []
    const review = approvalOf.get(delivery.id)
    const decision = decisionOf.get(delivery.id)
    if (decision) return [{ delivery, project, board, review, failure: null, decision, stopped: null }]
    // Exhausted recovery stays in front of the human until Retry or the merge
    if (delivery.syncError) return [{ delivery, project, board, review, failure: null, decision: null, stopped: { error: delivery.syncError, fix: fixOf.get(delivery.id) ?? null } }]
    if (rebasing.has(delivery.id)) return []
    const given = failures.find(f => f.parentId === delivery.id && f.headSha === delivery.prHeadSha)
    const failure = given ? readAudit(given.detail).summary ?? REVIEW_FAILED : null
    return boardComplete(board) && (review || failure) ? [{ delivery, project, board, review, failure, decision: null, stopped: null }] : []
  })
}

async function openDeliveries(db: Executor, parentId?: string) {
  const waiting = await waitingDeliveries(db, parentId)
  if (waiting.length === 0) return []
  const entries = await deliveryEntries(db, waiting.map(w => w.delivery.id))
  return waiting.map((item) => {
    const type: 'delivery_review' | 'delivery_conflict' = item.decision || item.stopped ? 'delivery_conflict' : 'delivery_review'
    const all = entries.get(item.delivery.id) ?? []
    const arrivals = all.filter(e => ARRIVAL_EVENTS[type].includes(e.event ?? ''))
    const at = (arrivals[0]?.createdAt ?? item.delivery.updatedAt).toISOString()
    return { ...item, type, all, at, arrival: arrivalKey({ id: item.delivery.id, type, at }, arrivals) }
  })
}

type OpenDelivery = Awaited<ReturnType<typeof openDeliveries>>[number]

async function prepareDeliveryItems(db: Executor, open: OpenDelivery[]): Promise<PreparedItem<DeliveryReviewItem | DeliveryConflictItem>[]> {
  if (open.length === 0) return []
  const [boards, roundsByDelivery] = await Promise.all([
    boardsWithEvidence(db, open.map(({ project, board }) => ({ project, rows: board }))),
    listDeliveryRoundsFor(db, open.filter(o => o.type === 'delivery_review').map(o => o.delivery.id))
  ])
  const changed = open.flatMap(({ all }, i) => all.some(e => e.event === CHANGES_EVENT) ? boards[i]!.map(b => b.task.id) : [])
  const comments = await listCommentsFor(db, changed)
  const items = open.map(({ delivery, project, review, failure, decision, stopped, type, all, at, arrival }, i): PreparedItem<DeliveryReviewItem | DeliveryConflictItem> => {
    const shared = {
      id: delivery.id, parentId: delivery.id, taskId: null, taskRef: null, subject: delivery.title,
      project: projectTag(project),
      at, prUrl: delivery.prNumber ? pullRequestUrl(project.repository, delivery.prNumber) : treeUrl(project.repository, delivery.branch ?? project.defaultBranch), resolution: null, unread: true, headSha: delivery.prHeadSha ?? delivery.branch ?? delivery.id,
      ...deliveryChanges(all, boards[i]!, comments)
    }
    if (type === 'delivery_review') {
      const rounds = roundsByDelivery.get(delivery.id) ?? []
      const verdict = failure ?? review?.summary ?? 'Integration approved'
      return { item: { ...shared, type, preview: verdict, body: verdict, sender: failure || !review ? { name: 'Corral', role: 'system' } : { name: review.agent, role: 'reviewer' }, tasks: boards[i]!, reviewRounds: rounds, findings: rounds.at(-1)?.findings ?? [] }, arrival }
    }
    if (decision) {
      return { item: { ...shared, type, preview: decision.question, body: decision.question, sender: { name: 'Corral', role: 'system' }, targetBranch: project.defaultBranch, decision }, arrival }
    }
    const body = `Automatic recovery on this task has stopped. ${stopped!.error} Retry starts it again; nothing moves until then.`
    return { item: { ...shared, type, preview: stopped!.error, body, sender: { name: 'Corral', role: 'system' }, targetBranch: project.defaultBranch, stopped: stopped! }, arrival }
  })
  return items.sort((a, b) => Number(a.item.type === 'delivery_conflict') - Number(b.item.type === 'delivery_conflict'))
}

export async function deliveryInboxItems(db: Executor, parentId?: string): Promise<(DeliveryReviewItem | DeliveryConflictItem)[]> {
  return withMessages(db, await prepareDeliveryItems(db, await openDeliveries(db, parentId)))
}

// The arrivals that have no message yet, for InboxMessages
export async function unclaimedDeliveryItems(db: Executor, parentId?: string): Promise<PreparedItem<DeliveryReviewItem | DeliveryConflictItem>[]> {
  const open = await openDeliveries(db, parentId)
  if (open.length === 0) return []
  const stored = await storedMessages(db, open.map(o => o.arrival))
  return prepareDeliveryItems(db, open.filter(o => !stored.has(o.arrival)))
}
