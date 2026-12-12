import { schema, type Executor } from '@corral/db'
import { eq } from 'drizzle-orm'
import { endActiveRuns } from './run-lifecycle.ts'

const { deliveries, runs } = schema

// Deliveries whose review a mutation reset, with the runs that reset interrupted
export type InvalidatedDeliveries = Map<string, string[]>

// Called in the task mutation transaction, before the new board membership
// becomes visible. The delivery lock serializes this with claiming/reporting review.
export async function invalidateDeliveryReview(db: Executor, parentId: string | null, invalidated?: InvalidatedDeliveries): Promise<void> {
  if (!parentId) return
  const [delivery] = await db.select().from(deliveries).where(eq(deliveries.id, parentId)).for('update')
  // Changes requested stands until the delivery's fix work has merged
  if (!delivery?.prNumber || delivery.reviewState === 'merged' || delivery.reviewState === 'changes_requested') return
  await db.update(deliveries).set({ reviewState: 'open', approvedHeadSha: null, approvedBaseSha: null, updatedAt: new Date() }).where(eq(deliveries.id, parentId))
  const interrupted = await endActiveRuns(db, eq(runs.parentId, parentId), { state: 'interrupted', error: 'Task board changed; integration review must run again' }, new Date())
  invalidated?.set(parentId, [...invalidated.get(parentId) ?? [], ...interrupted])
}
