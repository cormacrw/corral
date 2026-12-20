import { index, text, timestamp } from 'drizzle-orm/pg-core'
import { createdAt } from './columns.ts'
import { stable } from './schemas.ts'

// Stable's machines (D34): who has joined the network, by hashed credential.
// Runner status itself is in memory. Only the Stable service writes these.
export const stableMachines = stable.table('machines', {
  runnerId: text().primaryKey(),
  name: text().notNull(),
  credentialHash: text().notNull().unique(),
  enrolledAt: createdAt(),
  lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow()
})

// One-time join tokens from "Add machine", hashed; spent or expired ones go
export const stableJoinTokens = stable.table('join_tokens', {
  hash: text().primaryKey(),
  name: text(),
  expiresAt: timestamp({ withTimezone: true }).notNull()
}, t => [index().on(t.expiresAt)])

// Private-network and shared-token runners have no enrollment row.
export const stablePauses = stable.table('pauses', {
  runnerId: text().primaryKey()
})
