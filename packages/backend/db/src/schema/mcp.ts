import { text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { createdAt } from './columns.ts'
import { corral } from './schemas.ts'

// Tokens for agents outside Corral, through the MCP gateway (D37). Shared by
// every app, so in `corral`. Only the secret's hash is kept; a revoked token
// is deleted.
export const mcpTokens = corral.table('mcp_tokens', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  secretHash: text().notNull().unique(),
  // The secret's last characters, to tell tokens apart in Settings
  hint: text().notNull(),
  toolsets: text().array().notNull(),
  createdAt: createdAt(),
  lastUsedAt: timestamp({ withTimezone: true }),
  lastClient: text()
})
