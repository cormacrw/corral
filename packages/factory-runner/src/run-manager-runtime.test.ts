import type { RunnerMessage } from '@corral/contracts'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentLauncher, RuntimeOptions } from '@corral/stable-runner/agent-runtime'
import type { RunnerConfig } from './config.ts'
import type { ToolServer } from './mcp.ts'
import { RunManager } from './run-manager.ts'
import { createRuntimes } from '@corral/stable-runner/runtimes'
import { createTestDataDir, pmJob, testConfig, testConnection } from './test-repo.ts'

// A runtime that answers at once without starting a process
function fakeRuntime(id: string, calls: RuntimeOptions[]): AgentLauncher {
  return {
    id,
    spawn(options) {
      calls.push(options)
      options.onLine('{}', { events: [{ type: 'message', text: `Hello from ${id}` }], sessionId: 'fake-session', rateLimit: null, result: { isError: false, text: 'Done' } })
      return { pid: -1, exited: Promise.resolve({ code: 0, signal: null }), kill: () => {} }
    }
  }
}

describe('RunManager runtimes', () => {
  let dataDir: string
  let config: RunnerConfig
  let sent: RunnerMessage[]
  const connection = testConnection((message: RunnerMessage) => sent.push(message) > 0)
  const tools = { register: () => () => {}, url: () => 'http://127.0.0.1:9/mcp' } as unknown as ToolServer

  beforeEach(async () => {
    dataDir = await createTestDataDir()
    // A binary that doesn't exist: nothing here may start `claude`
    config = testConfig(dataDir, { claudeBin: '/nonexistent/claude', pmWarmSeconds: 300 })
    sent = []
  })

  afterEach(async () => {
    await rm(dirname(dataDir), { recursive: true, force: true })
  })

  async function finish(runId: string) {
    await expect.poll(() => sent.find(m => m.type === 'run.ended' && m.runId === runId), { timeout: 10_000 }).toBeTruthy()
    return sent.filter(m => 'runId' in m && m.runId === runId)
  }

  it('registers Claude Code as claude-code and Codex as codex', () => {
    const registry = createRuntimes(config).registry
    expect([...registry.keys()]).toEqual(['claude-code', 'codex'])
    expect(registry.get('claude-code')?.spawnSession).toBeTypeOf('function')
    // No streaming session: a Codex PM turn is a one-shot resume
    expect(registry.get('codex')?.spawnSession).toBeUndefined()
  })

  it('ends a Codex run that hits its usage limit as rate_limited with the reset time', async () => {
    const fixture = join(import.meta.dirname, '..', '..', 'stable-runner', 'src', 'fixtures', 'codex', 'usage-limit.jsonl')
    const codexBin = join(dirname(dataDir), 'codex')
    // Stands in for `codex`: logs its arguments and prints the fixture
    await writeFile(codexBin, `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.args"\ncat > "$0.stdin"\ncat ${JSON.stringify(fixture)}\nexit 1\n`)
    await chmod(codexBin, 0o755)
    const manager = new RunManager(config, connection, tools, createRuntimes({ ...config, codexBin }).registry)
    manager.assign(pmJob({ runId: 'r1', runtime: 'codex', prompt: 'Plan it', model: 'gpt-5.5-codex' }))
    const messages = await finish('r1')

    expect(messages.find(m => m.type === 'run.started')).toMatchObject({ agentSessionId: '01a185f0-2c11-7a40-9d1e-3f4b5c6d7e8f' })
    expect(messages.find(m => m.type === 'run.ended')).toMatchObject({ exit: { kind: 'rate_limited', resetsAt: new Date(2026, 9, 30, 15, 5).toISOString() } })
    const args = (await readFile(`${codexBin}.args`, 'utf8')).trim().split('\n')
    expect(args.slice(0, 2)).toEqual(['exec', '--json'])
    expect(args).toContain('mcp_servers.corral.url="http://127.0.0.1:9/mcp"')
    expect(args.slice(-2)).toEqual(['--', '-'])
    expect(await readFile(`${codexBin}.stdin`, 'utf8')).toBe('Plan it')
  })

  it('preserves a CLI-reported connection failure instead of reducing it to exit code 1', async () => {
    const runtime = fakeRuntime('codex', [])
    runtime.spawn = (options) => {
      options.onLine('{}', { sessionId: 'cut-session', events: [], rateLimit: null, result: { isError: true, text: 'stream disconnected before completion' } })
      return { pid: -1, exited: Promise.resolve({ code: 1, signal: null }), kill: () => {} }
    }
    const manager = new RunManager(config, connection, tools, new Map([['codex', runtime]]))
    manager.assign(pmJob({ runId: 'cut', runtime: 'codex' }))
    expect((await finish('cut')).find(m => m.type === 'run.ended')).toMatchObject({ exit: { kind: 'error', message: 'stream disconnected before completion' } })
  })

  it('reports phase and tool timings on run.ended for a Codex run', async () => {
    const fixture = join(import.meta.dirname, '..', '..', 'stable-runner', 'src', 'fixtures', 'codex', 'tools.jsonl')
    const codexBin = join(dirname(dataDir), 'codex')
    await writeFile(codexBin, `#!/bin/sh\ncat ${JSON.stringify(fixture)}\n`)
    await chmod(codexBin, 0o755)
    const manager = new RunManager(config, connection, tools, createRuntimes({ ...config, codexBin }).registry)
    manager.assign(pmJob({ runId: 'r1', runtime: 'codex' }))
    const ended = (await finish('r1')).find(m => m.type === 'run.ended')!
    const timings = (ended as Extract<RunnerMessage, { type: 'run.ended' }>).timings!

    expect(timings.phases.map(p => p.phase)).toEqual(expect.arrayContaining(['worktree_prepare', 'session_setup', 'agent_cold_start']))
    expect(timings.tools.map(t => t.tool)).toEqual(expect.arrayContaining(['Bash', 'Edit']))
    for (const tool of timings.tools) expect(tool.count).toBeGreaterThan(0)
    const sum = timings.phases.reduce((total, p) => total + p.durationMs, 0)
    expect(Math.abs(sum - timings.totalMs)).toBeLessThanOrEqual(timings.phases.length)
  })

  it('times a Claude Code run from its parsed tool events, and a resumed one as a resume', async () => {
    const runtime = fakeRuntime('claude-code', [])
    const spawn = runtime.spawn.bind(runtime)
    runtime.spawn = (options) => {
      options.onLine('{}', { events: [{ type: 'tool_call', id: 't1', tool: 'Read', input: {} }], sessionId: null, rateLimit: null, result: null })
      options.onLine('{}', { events: [{ type: 'tool_result', id: 't1', output: '', isError: false }], sessionId: null, rateLimit: null, result: null })
      return spawn(options)
    }
    const manager = new RunManager({ ...config, pmWarmSeconds: 0 }, connection, tools, new Map([['claude-code', runtime]]))
    manager.assign(pmJob({ runId: 'r1', agentSessionId: 'old', planSessionId: 's1' }))
    const ended = (await finish('r1')).find(m => m.type === 'run.ended') as Extract<RunnerMessage, { type: 'run.ended' }>

    expect(ended.timings!.phases.map(p => p.phase)).toContain('agent_resume')
    expect(ended.timings!.phases.map(p => p.phase)).not.toContain('agent_cold_start')
    expect(ended.timings!.tools).toEqual([expect.objectContaining({ tool: 'Read', count: 1 })])
  })

  it('still sends timings for a run that never started an agent', async () => {
    const manager = new RunManager(config, connection, tools, createRuntimes(config).registry)
    manager.assign(pmJob({ runId: 'r1', runtime: 'nope' }))
    const ended = (await finish('r1')).find(m => m.type === 'run.ended') as Extract<RunnerMessage, { type: 'run.ended' }>
    expect(ended.timings).toMatchObject({ phases: [{ phase: 'other' }], tools: [] })
  })

  it('ends a job with an unknown runtime with an error that names it', async () => {
    const manager = new RunManager(config, connection, tools, createRuntimes(config).registry)
    manager.assign(pmJob({ runId: 'r1', runtime: 'nope' }))
    const ended = (await finish('r1')).find(m => m.type === 'run.ended')

    expect(ended).toMatchObject({ type: 'run.ended', exit: { kind: 'error' } })
    const exit = ended!.type === 'run.ended' ? ended!.exit : null
    expect(exit?.kind === 'error' && exit.message).toContain('"nope"')
    expect(manager.activeRuns()).toEqual([])
  })

  it('starts the agent through the adapter the job names', async () => {
    const calls: RuntimeOptions[] = []
    const manager = new RunManager(config, connection, tools, new Map([['fake', fakeRuntime('fake', calls)]]))
    // The fake has no streaming session, so this PM turn runs one-shot even with warm sessions on
    manager.assign(pmJob({ runId: 'r1', runtime: 'fake', prompt: 'Plan it' }))
    const messages = await finish('r1')

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ prompt: 'Plan it', model: null, resumeSessionId: null })
    expect(messages.find(m => m.type === 'run.started')).toMatchObject({ agentSessionId: 'fake-session' })
    expect(messages.flatMap(m => m.type === 'run.events' ? m.events : [])).toContainEqual({ type: 'message', text: 'Hello from fake' })
    expect(messages.find(m => m.type === 'run.ended')).toMatchObject({ exit: { kind: 'exited', code: 0 } })
  })
})
