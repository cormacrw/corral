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

// Chat model ids are CLI arguments. Default is null and omits --model.
// Refresh from Claude aliases, Codex's visible models and `agy models`.
export const CHAT_MODELS: Record<AgentRuntime, readonly { id: string, label: string }[]> = {
  'claude-code': [
    { id: 'fable', label: 'Fable' },
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' }
  ],
  'codex': [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
    { id: 'gpt-6-astra', label: 'GPT-6-Astra' },
    { id: 'gpt-6-sol', label: 'GPT-6-Sol' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' }
  ],
  'antigravity': [
    { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)' },
    { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)' },
    { id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
    { id: 'gemini-4-carbon-medium', label: 'Gemini Carbon (Medium)' },
    { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)' },
    { id: 'gemini-4-carbon-low', label: 'Gemini Carbon (Low)' },
    { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
    { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)' },
    { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)' },
    { id: 'gemini-helium-low', label: 'Gemini Helium (Low)' },
    { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini Hydrogen (XHigh)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-low', label: 'Gemini Hydrogen (Low)' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
    { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
    { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' }
  ]
}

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
