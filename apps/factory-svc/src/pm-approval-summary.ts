import type { Database, TaskRow } from '@corral/db'
import { heldHumanChecks } from './human-checks.ts'

export { heldHumanChecks }

// D28: Confirm explicitly attests to the current human checks. Re-preparing
// this suffix also invalidates a card when those checks change (D30).
export async function humanApprovalSummary(db: Database, taskId: string): Promise<string> {
  const criteria = await heldHumanChecks(db, taskId)
  return criteria.length ? `. Confirming says you checked: ${criteria.map(criterion => criterion.text).join('; ')}` : ''
}

// Deleting a task takes its human gates with it, so the card says which
export async function lostByDeleting(db: Database, task: Pick<TaskRow, 'id' | 'humanReview'>): Promise<string> {
  const lost = [...(task.humanReview ? ['its human review'] : []), ...(await heldHumanChecks(db, task.id)).map(c => `the human check "${c.text}"`)]
  return lost.length ? `. This drops ${lost.join(', ')}` : ''
}
