import { markdownToRichText, type Actor, type ReviewMode, type DeliveryReviewState } from '@corral/core'
import { schema, type DeliveryRow, type Executor, type TaskRow } from '@corral/db'
import { eq, inArray } from 'drizzle-orm'

// A delivery for a test to start from (D31): an unlisted parent task with the
// given delivery fields, or the delivery of an existing task given as taskId.
// Awaited alone it inserts; `.returning()` gives the rows through the
// deliveries mapping, as an insert into the old delivery table did.
export interface DeliveryInput {
  projectId: string
  title: string
  createdBy: Actor
  taskId?: string | null
  description?: string
  priority?: TaskRow['priority']
  reviewMode?: ReviewMode
  branch?: string | null
  prNumber?: number | null
  prHeadSha?: string | null
  approvedHeadSha?: string | null
  approvedBaseSha?: string | null
  reviewState?: DeliveryReviewState | null
  syncError?: string | null
  mergeCommitSha?: string | null
  mergedAt?: Date | null
}

export function insertDeliveries(db: Executor, input: DeliveryInput | DeliveryInput[]): PromiseLike<void> & { returning: () => Promise<DeliveryRow[]> } {
  const inserting = (async () => {
    const ids: string[] = []
    for (const d of [input].flat()) {
      const delivery = {
        deliveryReviewMode: d.reviewMode ?? 'parent',
        deliveryBranch: d.branch ?? null,
        deliveryPrNumber: d.prNumber ?? null,
        deliveryPrHeadSha: d.prHeadSha ?? null,
        deliveryApprovedHeadSha: d.approvedHeadSha ?? null,
        deliveryApprovedBaseSha: d.approvedBaseSha ?? null,
        deliveryReviewState: d.reviewState ?? null,
        deliverySyncError: d.syncError ?? null,
        deliveryMergeCommitSha: d.mergeCommitSha ?? null,
        deliveryMergedAt: d.mergedAt ?? null,
        deliveryUpdatedAt: new Date()
      }
      if (d.taskId) {
        await db.update(schema.tasks).set(delivery).where(eq(schema.tasks.id, d.taskId))
        ids.push(d.taskId)
        continue
      }
      const [row] = await db.insert(schema.tasks).values({
        projectId: d.projectId, number: null, title: d.title, status: 'parent', type: 'task', createdBy: d.createdBy,
        description: d.description?.trim() ? markdownToRichText(d.description) : null,
        ...(d.priority && { priority: d.priority }),
        ...delivery
      }).returning({ id: schema.tasks.id })
      ids.push(row!.id)
    }
    return ids
  })()
  const rows = async () => {
    const ids = await inserting
    const found = await db.select().from(schema.deliveries).where(inArray(schema.deliveries.id, ids))
    return ids.map(id => found.find(r => r.id === id)!)
  }
  return { then: (resolve, reject) => inserting.then(() => undefined).then(resolve, reject), returning: rows }
}

// The delivery of a parent task, read back through the mapping
export async function deliveryRow(db: Executor, id: string): Promise<DeliveryRow> {
  const [row] = await db.select().from(schema.deliveries).where(eq(schema.deliveries.id, id))
  return row!
}
