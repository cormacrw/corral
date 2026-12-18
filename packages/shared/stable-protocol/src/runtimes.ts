// The agent CLIs a runner can have, and the runtimes apps run agents on (D15,
// D18). Neutral names, never an auth method (agent-runtime-and-auth.md). Free
// of zod and Node, so every app and the web app can import it.

export const CLI_IDS = ['claude', 'codex', 'antigravity'] as const
export type CliId = typeof CLI_IDS[number]

// Each runtime and the CLI it needs on the runner
export const AGENT_RUNTIMES = { 'claude-code': 'claude', 'codex': 'codex', 'antigravity': 'antigravity' } as const satisfies Record<string, CliId>
export type AgentRuntime = keyof typeof AGENT_RUNTIMES
export const AGENT_RUNTIME_IDS = Object.keys(AGENT_RUNTIMES) as [AgentRuntime, ...AgentRuntime[]]

export const DEFAULT_AGENT_RUNTIME: AgentRuntime = 'claude-code'

// Runtimes with a long-lived session that takes messages while it runs.
// Codex and Antigravity run one prompt to the end.
export const RUNTIMES_TAKING_MESSAGES: readonly AgentRuntime[] = ['claude-code']

export function runtimeOfCli(cli: CliId): AgentRuntime {
  return AGENT_RUNTIME_IDS.find(runtime => AGENT_RUNTIMES[runtime] === cli)!
}

// One CLI as a runner found it: installed (a version) and signed in or not.
// Stable never reads the login itself (D2).
export interface DetectedCli {
  id: CliId
  version: string | null
  signedIn: boolean
}
