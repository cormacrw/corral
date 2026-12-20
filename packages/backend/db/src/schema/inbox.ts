import { text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { createdAt } from './columns.ts'
import { projects } from './projects.ts'
import { conversations } from './reins.ts'
import { factory } from './schemas.ts'

// Explicit PM messages survive the conversation that sent them. The run
// identifies the sending Reins turn even after its conversation is deleted.
export const pmMessages = factory.table('pm_messages', {
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid().references(() => projects.id, { onDelete: 'cascade' }),
  sessionId: uuid().references(() => conversations.id, { onDelete: 'set null' }),
  runId: uuid().notNull(),
  title: text().notNull(),
  body: text().notNull(),
  createdAt: createdAt(),
  readAt: timestamp({ withTimezone: true }),
  dismissedAt: timestamp({ withTimezone: true })
})

// One durable claim/result per arrival, including failed/offline attempts.
// Keys include the entity, item type and arrival time, so late jobs cannot
// replace the message for a newer review of the same task.
export const inboxMessages = factory.table('inbox_messages', {
  arrival: text().primaryKey(),
  message: text().notNull(),
  createdAt: createdAt()
})

// When the human last opened an Inbox item, by `<type>:<id>` (the item's type
// and ID as the Inbox lists them). Items are derived, not stored, so their read
// state lives here. An item is unread until opened, and again once it arrives
// anew after that, so a task back in Human review shows as new. Plan threads,
// PM messages and release notes keep their own flags.
export const inboxReads = factory.table('inbox_reads', {
  key: text().primaryKey(),
  readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow()
})
