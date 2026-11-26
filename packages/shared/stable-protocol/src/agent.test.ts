import { describe, expect, it } from 'vitest'
import { agentAppMessageSchema, agentRunnerMessageSchema, type AgentAppMessage, type AgentRunnerMessage } from './agent.ts'

const roundTrip = <T>(schema: { parse(value: unknown): T }, message: T) => schema.parse(JSON.parse(JSON.stringify(message)))

describe('the agent protocol', () => {
  it('carries every app → runner message through JSON unchanged', () => {
    const messages: AgentAppMessage[] = [
      {
        type: 'agent.start', turnId: 't1', epoch: 2, runtime: 'claude-code', model: null, prompt: 'Hi', fallbackPrompt: 'The conversation so far', systemPrompt: 'Be brief',
        resumeSessionId: 's1', warm: { key: 'conversation-1', idleSeconds: 300 }, workspace: { kind: 'checkout', repository: 'acme/app', ref: 'main' },
        tools: [{ app: 'factory', name: 'list_tasks', description: 'The board', inputSchema: { type: 'object', properties: {} }, confirm: 'never' }], timeoutSeconds: 600
      },
      { type: 'agent.start', turnId: 't2', epoch: 1, runtime: 'codex', model: 'gpt-5', prompt: 'Hi', fallbackPrompt: null, systemPrompt: '', resumeSessionId: null, warm: null, workspace: { kind: 'scratch' }, tools: [], timeoutSeconds: 60 },
      { type: 'agent.stop', turnId: 't1', reason: 'The human stopped it' },
      { type: 'tool.result', callId: 'c1', ok: true, result: { tasks: [] } },
      { type: 'tool.result', callId: 'c2', ok: false, error: 'No such task' },
      { type: 'job.request', jobId: 'j1', job: { kind: 'ask', runtime: 'claude-code', prompt: 'A title', model: 'haiku', timeoutMs: 30_000 } }
    ]
    for (const message of messages) expect(roundTrip(agentAppMessageSchema, message)).toEqual(message)
  })

  it('carries every runner → app message through JSON unchanged', () => {
    const messages: AgentRunnerMessage[] = [
      { type: 'agent.started', turnId: 't1', epoch: 2, agentSessionId: 's2', resumeFailed: true },
      { type: 'agent.events', turnId: 't1', epoch: 2, events: [{ type: 'message', text: 'Hello' }, { type: 'tool_call', id: 'x', tool: 'mcp__corral__list_tasks', input: {} }, { type: 'usage', inputTokens: 1, cacheReadTokens: 0, outputTokens: 2 }] },
      { type: 'tool.call', turnId: 't1', epoch: 2, callId: 'c1', tool: 'list_tasks', input: { status: 'ready' } },
      { type: 'agent.ended', turnId: 't1', epoch: 2, exit: { kind: 'exited', code: 0 }, agentSessionId: 's2', timings: { totalMs: 5, phases: [{ phase: 'agent', durationMs: 5 }], tools: [] } },
      { type: 'agent.ended', turnId: 't3', epoch: 1, exit: { kind: 'rate_limited', resetsAt: null }, agentSessionId: null },
      { type: 'job.result', jobId: 'j1', ok: true, result: { kind: 'ask', text: 'A title' } },
      { type: 'job.result', jobId: 'j2', ok: false, error: 'No such runtime' }
    ]
    for (const message of messages) expect(roundTrip(agentRunnerMessageSchema, message)).toEqual(message)
  })

  it('refuses a turn without a workspace it can make', () => {
    const start = { type: 'agent.start', turnId: 't1', epoch: 1, runtime: 'claude-code', model: null, prompt: 'Hi', fallbackPrompt: null, systemPrompt: '', resumeSessionId: null, warm: null, tools: [], timeoutSeconds: 60 }
    expect(agentAppMessageSchema.safeParse({ ...start, workspace: { kind: 'checkout', repository: '../etc', ref: 'main' } }).success).toBe(false)
    expect(agentAppMessageSchema.safeParse({ ...start, workspace: { kind: 'checkout', repository: 'acme/app', ref: 'main' } }).success).toBe(true)
  })
})
