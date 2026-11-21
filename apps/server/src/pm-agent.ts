import { schema, type Executor } from '@corral/db'
import { asc } from 'drizzle-orm'

const { reinsAgent } = schema

// Juno, whose name Factory shows on what it did: Reins' agent (D36), read
// from the same database. Factory's own PM agent row is only history now.
export async function findPmAgent(db: Executor) {
  const [pm] = await db.select().from(reinsAgent).orderBy(asc(reinsAgent.createdAt)).limit(1)
  return pm ?? null
}
