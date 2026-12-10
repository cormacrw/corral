// Reins, the agent for all of Corral (D36, docs/reins.md). main.ts runs it on
// its own; apps/demo-svc and Factory's tests embed it (embedReins).
export { Reins, type ReinsOptions } from './reins.ts'
export { reinsRoutes } from './routes.ts'
export { ReinsEventBus, isReinsEvent, type ReinsEvent, type ReinsEvents } from './events.ts'
export { reinsInProcess } from './reins-link.ts'
export { REINS_RUNNER_ROLE, TURN_TIMEOUT_SECONDS, lastReply, type TurnOutcome } from './turns.ts'
export { ToolError, threadText } from './conversations.ts'
export { DEFAULT_AGENT_NAME, ensureAgent } from './agent.ts'
export { attention } from './attention.ts'
export { cleanSessionTitle, isGrillRequest, pmFallbackPrompt, pmPrompt, questionText, sessionTitlePrompt, systemPrompt, type PmHistoryMessage } from './prompts.ts'
export { embedReins, type EmbeddedReins, type ReinsEmbedContext } from './embed.ts'
