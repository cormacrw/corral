// Shared with Reins' server (D36): one error shape whichever app answers
export { ApiFailure, failureReason, fromDatabaseError, notFound, requireHuman } from '@corral/contracts'

// Thrown back to the agent as a tool error, in words it can act on
export class ToolError extends Error {}
