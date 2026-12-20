// The agent CLIs and runtimes come from the Stable network (D34), which every
// app on it shares; Factory's agents each run on one of them (D15).
export { AGENT_RUNTIME_IDS, AGENT_RUNTIMES, CHAT_MODELS, CLI_IDS, DEFAULT_AGENT_RUNTIME, RUNTIMES_TAKING_MESSAGES, runtimeOfCli } from '@corral/stable-protocol/runtimes'
export type { AgentRuntime, CliId } from '@corral/stable-protocol/runtimes'
