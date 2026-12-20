import { isPrFree } from '@corral/core'
import { schema, type Executor, type TaskRow } from '@corral/db'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { auditText } from './audit.ts'
import { CRITERIA_ORDER } from './criteria.ts'

// Human checks and the approvals that confirm them (D28). Approving a review
// confirms every human check it showed; nothing else marks one met.

const { acceptanceCriteria, auditLog, deliveries } = schema

interface Check { id: string, text: string }

// The task's criteria a human checks, in order
export async function heldHumanChecks(db: Executor, taskId: string): Promise<{ id: string, text: string, checkedByHuman: boolean }[]> {
  return db.select({ id: acceptanceCriteria.id, text: acceptanceCriteria.text, checkedByHuman: acceptanceCriteria.checkedByHuman }).from(acceptanceCriteria)
    .where(and(eq(acceptanceCriteria.taskId, taskId), eq(acceptanceCriteria.checkedByHuman, true)))
    .orderBy(...CRITERIA_ORDER)
}

// Whether an approval would confirm a check the human never saw: one added or
// reworded since the review was read. Without `shown` the caller vouches for
// the current checks itself, as a PM confirmation card does.
export function unseenHumanChecks(current: readonly Check[], shown: readonly Check[] | undefined): boolean {
  return shown !== undefined && current.some(c => !shown.some(s => s.id === c.id && s.text === c.text))
}

// An approval stands while the work stays approved. Requesting changes, or a
// rebase that returns it to Human review, reopens its checks (D24).
const APPROVED: readonly string[] = ['ready_to_merge', 'merged']

// The human checks among `criteria` that a person's approval confirmed and that
// still read as they did then. A task with its own Human review is confirmed by
// its approval; a PR-free subtask by the approval of its task's review (D27).
export async function confirmedHumanChecks(
  db: Executor,
  rows: TaskRow[],
  criteria: { id: string, taskId: string, text: string, checkedByHuman: boolean }[]
): Promise<Set<string>> {
  const flagged = criteria.filter(c => c.checkedByHuman)
  const withChecks = new Set(flagged.map(c => c.taskId))
  const tasks = rows.filter(r => withChecks.has(r.id))
  const own = tasks.filter(t => !isPrFree(t) && APPROVED.includes(t.status)).map(t => t.id)
  const viaParent = tasks.filter(t => isPrFree(t) && t.parentId !== null)
  const parentIds = [...new Set(viaParent.map(t => t.parentId!))]
  const [ownApprovals, parents] = await Promise.all([
    own.length > 0
      ? db.selectDistinctOn([auditLog.taskId], { taskId: auditLog.taskId, detail: auditLog.detail }).from(auditLog)
          .where(and(inArray(auditLog.taskId, own), eq(auditLog.action, 'task.transition'), sql`${auditText('task.transition', 'event')} = 'human_approve'`))
          .orderBy(auditLog.taskId, desc(auditLog.createdAt), desc(auditLog.id))
      : [],
    parentIds.length > 0
      ? db.select({ id: deliveries.id, reviewState: deliveries.reviewState }).from(deliveries).where(inArray(deliveries.id, parentIds))
      : []
  ])
  const approvedParents = parents.filter(p => APPROVED.includes(p.reviewState ?? '')).map(p => p.id)
  const parentApprovals = approvedParents.length > 0
    ? await db.select({ detail: auditLog.detail }).from(auditLog)
        .where(and(eq(auditLog.action, 'delivery.pr'), inArray(auditText('delivery.pr', 'parentId'), approvedParents), sql`${auditText('delivery.pr', 'event')} = 'human_approved'`))
        .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    : []
  // Confirmed criterion → its wording then; null for an approval from before wordings were kept
  const confirmed = new Map<string, string | null>()
  const record = (detail: unknown) => {
    const { confirmedChecks, confirmedCriteria } = detail as { confirmedChecks?: Check[], confirmedCriteria?: string[] }
    if (confirmedChecks) for (const c of confirmedChecks) confirmed.set(c.id, c.text)
    else for (const id of confirmedCriteria ?? []) confirmed.set(id, null)
  }
  for (const approval of ownApprovals) record(approval.detail)
  const seen = new Set<string>()
  for (const approval of parentApprovals) {
    // Newest first: only a parent's latest approval counts
    const parentId = (approval.detail as { parentId: string }).parentId
    if (seen.has(parentId)) continue
    seen.add(parentId)
    record(approval.detail)
  }
  // An approval says nothing about another task's criteria
  const eligible = new Set([...own, ...viaParent.filter(t => approvedParents.includes(t.parentId!)).map(t => t.id)])
  return new Set(flagged.filter(c => eligible.has(c.taskId) && confirmed.has(c.id) && (confirmed.get(c.id) ?? c.text) === c.text).map(c => c.id))
}
