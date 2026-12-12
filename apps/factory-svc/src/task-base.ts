import { COMMIT_OUTCOMES, deliversCode, errorText } from '@corral/core'
import { schema, type Executor, type ProjectRow, type TaskRow } from '@corral/db'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { MAX_CI_FIXES } from './retries.ts'
import type { GitHubClient } from './github.ts'
import { branchSlug } from './projects.ts'
import { taskCriteria } from './criteria.ts'

const CODE_SUBMISSIONS = COMMIT_OUTCOMES.filter(outcome => outcome !== 'design_submitted')

// Submissions in a row, newest back, that were CI fixes. Any other submission
// ends the count, and a human's Retry leads to one.
export async function ciFixesInARow(db: Executor, taskId: string): Promise<number> {
  const rows = await db.select({ fixKind: schema.runs.fixKind }).from(schema.runs)
    .where(and(eq(schema.runs.taskId, taskId), eq(schema.runs.role, 'developer'), eq(schema.runs.state, 'completed'), inArray(schema.runs.outcome, CODE_SUBMISSIONS)))
    .orderBy(desc(schema.runs.number)).limit(MAX_CI_FIXES)
  const other = rows.findIndex(row => row.fixKind !== 'ci')
  return other === -1 ? rows.length : other
}

// isTransient judges it by its cause
export class DeliveryBranchError extends Error {}

// A task's criteria and this round's evidence, and the agent-checkable
// criteria with none yet (D21, D28)
export async function evidenceState(db: Executor, task: { id: string, reviewRounds: number }) {
  const criteria = await taskCriteria(db, task.id)
  const attached = await db.select({ criterionId: schema.evidence.criterionId }).from(schema.evidence)
    .where(and(eq(schema.evidence.taskId, task.id), eq(schema.evidence.round, task.reviewRounds)))
  return { criteria, attached, missing: criteria.filter(c => !c.checkedByHuman && !attached.some(e => e.criterionId === c.id)) }
}

// A fix of the delivery branch works on a candidate branch of its own, which only
// reaches the delivery branch once Corral publishes it (D29)
export const deliveryResolutionBranch = (operationId: string) => `corral/delivery-rebase/${operationId}`

// Resolve at every boundary so jobs, prompts, PRs and conflicts agree.
// Supplying GitHub prepares the base before the first developer assignment.
export async function taskBase(db: Executor, task: TaskRow, project: ProjectRow, github?: GitHubClient): Promise<string> {
  if (!task.parentId || !deliversCode(task.type)) return project.defaultBranch
  const [delivery] = await db.select().from(schema.deliveries).where(eq(schema.deliveries.id, task.parentId))
  if (!delivery || delivery.reviewMode === 'direct' || delivery.reviewState === 'merged') return project.defaultBranch
  const branch = delivery.branch ?? `corral/delivery-${delivery.id}-${branchSlug(delivery.title)}`
  if (github) {
    try {
      if (!await github.branchHead(project.repository, branch)) {
        const sha = await github.branchHead(project.repository, project.defaultBranch)
        if (!sha) throw new Error(`target branch ${project.defaultBranch} does not exist`)
        await github.createBranch(project.repository, branch, sha)
      }
    } catch (error) {
      throw new DeliveryBranchError(`Could not prepare delivery branch ${branch}: ${errorText(error)}`, { cause: error })
    }
    if (!delivery.branch) {
      // Guard with isNull(deliveries.branch) so concurrent runs never overwrite a branch chosen first
      const [claimed] = await db.update(schema.deliveries).set({ branch }).where(and(eq(schema.deliveries.id, delivery.id), isNull(schema.deliveries.branch))).returning({ branch: schema.deliveries.branch })
      if (!claimed) {
        const [latest] = await db.select({ branch: schema.deliveries.branch }).from(schema.deliveries).where(eq(schema.deliveries.id, delivery.id))
        if (latest?.branch) return latest.branch
      }
    }
  }
  return branch
}
