import { deliversCode } from '@corral/core'
import { TASK_INTEGRATION_PROTOCOL } from '@corral/contracts'
import { schema, type Executor } from '@corral/db'
import { and, asc, eq, gt, isNull, max, notExists, sql } from 'drizzle-orm'
import { auditText } from './audit.ts'

const { auditLog, deliveries, reviews, tasks, taskSubmissions } = schema

type TaskFacts = Pick<typeof tasks.$inferSelect, 'prNumber' | 'branch' | 'type'>
type DeliveryFacts = Pick<typeof deliveries.$inferSelect, 'reviewMode' | 'branch' | 'reviewState'>

// D27's explicit rollout boundary. A delivery whose PR merged is over: tasks added
// after it take a PR to the target branch (taskBase).
function prFreeEligible(task: TaskFacts, delivery: DeliveryFacts | undefined): delivery is DeliveryFacts & { branch: string } {
  return task.prNumber === null && delivery?.reviewMode === 'parent' && delivery.reviewState !== 'merged' && !!delivery.branch
    && !!task.branch && task.branch !== delivery.branch && deliversCode(task.type)
}

// Persists the PR-free path for a task whose developer run is going to a runner
// that supports it; a legacy runner's run stays on the task-PR path. Selection
// is permanent, so every later run needs a supporting runner too.
export async function selectPrFreeProtocol(db: Executor, taskId: string) {
  return db.transaction(async (tx) => {
    const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt))).for('update')
    if (!task) throw new Error('Task not found')
    const [delivery] = task.parentId ? await tx.select().from(deliveries).where(eq(deliveries.id, task.parentId)).for('update') : []
    if (!prFreeEligible(task, delivery)) return task
    const [selected] = await tx.update(tasks).set({ integrationProtocol: TASK_INTEGRATION_PROTOCOL }).where(eq(tasks.id, taskId)).returning()
    return selected!
  })
}

// Oldest first; each revision adds a row and earlier ones are never rewritten
export async function listTaskSubmissions(db: Executor, taskId: string) {
  return db.select().from(taskSubmissions).where(eq(taskSubmissions.taskId, taskId)).orderBy(asc(taskSubmissions.sequence))
}

// Shared rollout boundary for the PR-free submission handler. Existing PRs
// remain legacy even in delivery mode; this never creates or moves a delivery branch.
export async function recordTaskSubmission(db: Executor, input: {
  taskId: string
  submittedHeadSha: string
  baseSha: string
}) {
  return db.transaction(async (tx) => {
    const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, input.taskId), isNull(tasks.deletedAt))).for('update')
    if (!task) throw new Error('Task not found')
    const [delivery] = task.parentId ? await tx.select().from(deliveries).where(eq(deliveries.id, task.parentId)).for('update') : []
    if (!prFreeEligible(task, delivery)) {
      throw new Error('PR-free submissions require a build task in a task reviewed as a whole, with its own branch and no existing task PR. Keep existing PRs, direct, standalone, spike and design tasks on their existing path.')
    }
    if (!input.submittedHeadSha.trim() || !input.baseSha.trim()) throw new Error('Submission requires head and base commits')
    const [latest] = await tx.select({ sequence: max(taskSubmissions.sequence) }).from(taskSubmissions).where(eq(taskSubmissions.taskId, task.id))
    const [submission] = await tx.insert(taskSubmissions).values({
      taskId: task.id, sequence: (latest?.sequence ?? 0) + 1,
      protocol: TASK_INTEGRATION_PROTOCOL, branch: task.branch!,
      submittedHeadSha: input.submittedHeadSha, baseSha: input.baseSha,
      targetBranch: delivery.branch
    }).returning()
    await tx.update(tasks).set({ integrationProtocol: TASK_INTEGRATION_PROTOCOL, headSha: input.submittedHeadSha, updatedAt: new Date() }).where(eq(tasks.id, task.id))
    return submission!
  })
}

// A review row that is a verdict on the task's latest submission. A human
// resolving Blocked resets the round counter (D10), so even this head and round
// may have a verdict from an older submission. Uses existing history so
// already-stranded tasks recover too.
export function verdictForSubmission(db: Executor) {
  return and(eq(reviews.taskId, tasks.id), eq(reviews.headSha, tasks.headSha), eq(reviews.round, tasks.reviewRounds),
    notExists(db.select({ one: sql`1` }).from(auditLog).where(and(
      eq(auditLog.taskId, tasks.id),
      eq(auditLog.action, 'task.transition'),
      sql`${auditText('task.transition', 'from')} = 'in_progress'`,
      sql`${auditText('task.transition', 'to')} = 'agent_review'`,
      gt(auditLog.createdAt, reviews.createdAt)
    ))))
}
