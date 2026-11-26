// Reins, the agent for all of Corral (D36, docs/reins.md): its server as a
// library. Factory's server embeds it when CORRAL_REINS_URL is unset;
// apps/reins runs it standalone.
export { Reins, type ReinsOptions } from './reins.ts'
export { reinsRoutes, REINS_APP_PATH } from './routes.ts'
export { ReinsEventBus, isReinsEvent, type ReinsEvent, type ReinsEvents } from './events.ts'
export { FACTORY_LINK_PATH, factoryOverHttp, NO_FACTORY, type FactoryLink } from './factory-link.ts'
export { reinsInProcess, reinsOverHttp, type ReinsLink, type StartFor, type TriageState } from './reins-link.ts'
export { REINS_APP, REINS_RUNNER_ROLE, TURN_TIMEOUT_SECONDS, lastReply, type TurnOutcome } from './turns.ts'
export { ToolError, threadText } from './conversations.ts'
export { DEFAULT_AGENT_NAME, ensureAgent } from './agent.ts'
export { attention } from './attention.ts'
export { cleanSessionTitle, isGrillRequest, pmFallbackPrompt, pmPrompt, questionText, sessionTitlePrompt, systemPrompt, type PmHistoryMessage } from './prompts.ts'
