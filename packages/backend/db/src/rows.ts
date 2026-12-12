import type * as schema from './schema.ts'
import type { deliveries } from './delivery-rows.ts'

// What a select of a whole row returns, for the tables the server passes around
export type ProjectRow = typeof schema.projects.$inferSelect
export type TaskRow = typeof schema.tasks.$inferSelect
// A parent task's delivery, through the mapping in delivery-rows.ts (D31)
export type DeliveryRow = typeof deliveries.$inferSelect
export type RunRow = typeof schema.runs.$inferSelect
export type AgentRow = typeof schema.agents.$inferSelect
export type { ConversationRow, MessageRow, TurnRow, ReinsAgentRow } from './schema/reins.ts'
export type OperationRow = typeof schema.taskIntegrationOperations.$inferSelect
export type SubmissionRow = typeof schema.taskSubmissions.$inferSelect
