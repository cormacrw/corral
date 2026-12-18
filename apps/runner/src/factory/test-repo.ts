import type { RunJob, RunnerMessage } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import { TEST_REPOSITORY } from '../stable/test-repo.ts'
import type { RunnerConfig } from './config.ts'
import type { RunConnection } from './run-outbox.ts'

export { createTestDataDir, TEST_REPOSITORY } from '../stable/test-repo.ts'

// Test-only fixture builder also supports malformed jobs for defensive workspace checks.
export function pmJob(overrides: Partial<{ [K in keyof RunJob]: RunJob[K] }> = {}): RunJob {
  return {
    runId: 'run-1',
    runNumber: 1,
    leaseEpoch: 1,
    role: 'pm',
    runtime: DEFAULT_AGENT_RUNTIME,
    projectId: 'project-1',
    repository: TEST_REPOSITORY,
    defaultBranch: 'main',
    taskId: null,
    taskRef: null,
    branch: null,
    headSha: null,
    planSessionId: 'session-1',
    agentSessionId: null,
    prompt: 'Hello',
    fallbackPrompt: null,
    model: null,
    timeoutSeconds: 60,
    ...overrides
  } as RunJob
}

// A runner config for tests. The binaries don't exist, so nothing here starts a real CLI.
export function testConfig(dataDir: string, overrides: Partial<RunnerConfig> = {}): RunnerConfig {
  return {
    runnerToken: undefined,
    dataDir,
    joinToken: undefined,
    stableUrl: new URL('http://127.0.0.1:9'),
    name: 'test',
    claudeBin: '/nonexistent/claude',
    claudeConfigDir: '/nonexistent/.claude',
    codexBin: '/nonexistent/codex',
    codexHome: '/nonexistent/.codex',
    antigravityBin: '/nonexistent/agy',
    antigravityHome: '/nonexistent/.gemini/antigravity-cli',
    gitAuthor: null,
    pmWarmSeconds: 0,
    smallModel: 'haiku',
    slots: 4,
    slotSource: { kind: 'explicit' },
    roles: ['pm', 'developer', 'reviewer', 'design'],
    buildSha: 'development',
    autoUpdate: false,
    ...overrides
  }
}

// A connection that hands each message to `send`; not connected unless asked,
// so a stopped run's WIP commit stays local
export function testConnection(send: (message: RunnerMessage) => boolean, connected = false): RunConnection {
  return { connected, send, refreshUpdateStatus: async () => {} }
}
