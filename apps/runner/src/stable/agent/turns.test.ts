import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { AgentRunnerMessage, AgentStart } from '@corral/stable-protocol/agent'
import { chmod, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentExit, AgentRuntime } from '../agent-runtime.ts'
import type { Capability } from '../connection.ts'
import { exec } from '../exec.ts'
import { createRuntimes } from '../runtimes.ts'
import { createTestDataDir, TEST_REPOSITORY } from '../test-repo.ts'
import { agentCapability } from './capability.ts'
import { IDLE_WORKSPACE_MS, sweepIdleWorkspaces } from './workspace.ts'

// Stands in for `claude`. With -p it answers once and exits; with
// --input-format stream-json it stays alive and answers each stdin message,
// until stdin closes. A --resume of any session but "fresh-session" fails at
// startup. "hang" never answers; "scribble" changes the working directory
// first. Each process starts a `sleep` helper in its group, like a dev server
// an agent leaves running, and logs both pids.
const FAKE_CLAUDE = `#!/usr/bin/env node
const { appendFileSync, writeFileSync } = require('node:fs')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const args = process.argv.slice(2)
const helper = spawn('sleep', ['600'], { stdio: 'ignore' })
appendFileSync(__filename + '.log', JSON.stringify({ args, cwd: process.cwd(), pid: process.pid, helperPid: helper.pid }) + '\\n')
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
if (resume && resume !== 'fresh-session') {
  console.error('No conversation found with session ID: ' + resume)
  helper.kill()
  process.exit(1)
}
function answer(content) {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fresh-session' }))
  if (content === 'hang') return
  if (content === 'scribble') {
    writeFileSync('scribble.txt', 'mine')
    appendFileSync('README.md', 'changed')
  }
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Answered ' + content + ' in ' + process.pid }] } }))
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done', session_id: 'fresh-session' }))
}
if (args.includes('-p')) {
  answer(args[args.indexOf('-p') + 1])
  helper.kill()
} else {
  createInterface({ input: process.stdin })
    .on('line', line => answer(JSON.parse(line).message.content))
    .on('close', () => process.exit(0))
}
`

interface Call { args: string[], cwd: string, pid: number, helperPid: number }

async function running(pid: number): Promise<boolean> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
  if (stat !== null) return !/^\d+ \(.*\) Z/.test(stat)
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

// Answers in-process: "call <tool>" calls the tool over the turn's MCP server
// and says what came back
const toolRuntime = {
  id: 'fake',
  spawn(options) {
    let exit!: (value: AgentExit) => void
    const exited = new Promise<AgentExit>(resolve => (exit = resolve))
    void (async () => {
      options.onLine('', { events: [], sessionId: 'tool-session', rateLimit: null, result: null })
      const client = new Client({ name: 'test', version: '1' })
      await client.connect(new StreamableHTTPClientTransport(new URL(options.mcpServers.corral!.url!)))
      // "upload <file>": saves an image in the working folder and uploads it
      const upload = options.prompt.startsWith('upload ') ? join(options.cwd, options.prompt.slice(7)) : null
      if (upload) await writeFile(upload, PNG)
      const result = upload
        ? await client.callTool({ name: 'upload_media', arguments: { path: upload } })
        : await client.callTool({ name: options.prompt.replace('call ', ''), arguments: { taskRef: 'COR-1' } })
      await client.close()
      options.onLine('', { events: [{ type: 'message', text: JSON.stringify(result.content) }], sessionId: null, rateLimit: null, result: null })
      exit({ code: 0, signal: null })
    })()
    return { pid: -1, exited, kill: signal => exit({ code: null, signal }) }
  },
  ask: async prompt => `A title for ${prompt}`
} satisfies Pick<AgentRuntime, 'spawn' | 'ask'> & { id: string } as unknown as AgentRuntime

describe('agent turns', () => {
  let dataDir: string
  let claudeBin: string
  let sent: AgentRunnerMessage[]
  let up: boolean
  let capability: Capability
  let app: { shutdown(): Promise<void> }

  beforeEach(async () => {
    dataDir = await createTestDataDir()
    claudeBin = join(dirname(dataDir), 'claude')
    await writeFile(claudeBin, FAKE_CLAUDE)
    await chmod(claudeBin, 0o755)
    sent = []
    up = true
    const runtimes = createRuntimes({ claudeBin, claudeConfigDir: '/nonexistent/.claude', codexBin: '/nonexistent/codex', codexHome: '/nonexistent/.codex', antigravityBin: join(dirname(dataDir), 'agy'), antigravityHome: '/nonexistent/.gemini/antigravity-cli' })
    const connection = {
      add(added: Capability) {
        capability = added
        return {
          get connected() {
            return up
          },
          send: (message: unknown) => up && sent.push(message as AgentRunnerMessage) > 0,
          refreshUpdateStatus: async () => {}
        }
      }
    }
    app = await agentCapability('reins', { connection, config: { dataDir, gitAuthor: null }, runtimes: { get: id => id === 'fake' ? toolRuntime : runtimes.get(id) } })
  })

  afterEach(async () => {
    await app.shutdown()
    for (const call of await calls().catch(() => [])) {
      for (const pid of [call.pid, call.helperPid]) {
        if (await running(pid)) process.kill(pid, 'SIGKILL')
      }
    }
    await rm(dirname(dataDir), { recursive: true, force: true })
  })

  const turn = (overrides: Partial<AgentStart> = {}): AgentStart => ({
    type: 'agent.start', turnId: 't1', epoch: 1, runtime: 'claude-code', model: null, prompt: 'hello', fallbackPrompt: null, systemPrompt: 'Be brief',
    resumeSessionId: null, warm: null, workspace: { kind: 'scratch' }, tools: [], timeoutSeconds: 60, ...overrides
  })

  async function finish(turnId: string) {
    await expect.poll(() => sent.some(m => m.type === 'agent.ended' && m.turnId === turnId), { timeout: 10_000 }).toBe(true)
    return sent.filter(m => 'turnId' in m && m.turnId === turnId)
  }

  async function calls(): Promise<Call[]> {
    const log = await readFile(`${claudeBin}.log`, 'utf8')
    return log.trim().split('\n').map(line => JSON.parse(line) as Call)
  }

  async function processesLeft(): Promise<number[]> {
    const pids = (await calls()).flatMap(call => [call.pid, call.helperPid])
    const alive = await Promise.all(pids.map(async pid => (await running(pid)) ? pid : null))
    return alive.filter(pid => pid !== null)
  }

  const replies = (messages: AgentRunnerMessage[]) => messages.flatMap(m => m.type === 'agent.events' ? m.events : []).flatMap(e => e.type === 'message' ? [e.text] : [])
  const git = (args: string[], cwd: string) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd })

  it('runs a one-shot turn and reports it started, what it said and how it ended, in order', async () => {
    capability.onMessage(turn())
    const messages = await finish('t1')

    const [call] = await calls()
    expect(call!.args).toEqual(expect.arrayContaining(['-p', 'hello', '--append-system-prompt', 'Be brief']))
    const types = messages.map(m => m.type)
    expect(types[0]).toBe('agent.started')
    expect(types.at(-1)).toBe('agent.ended')
    expect(types.slice(1, -1).every(type => type === 'agent.events')).toBe(true)
    expect(messages[0]).toMatchObject({ epoch: 1, agentSessionId: 'fresh-session' })
    expect(replies(messages)).toEqual([`Answered hello in ${call!.pid}`])
    expect(messages.at(-1)).toMatchObject({ exit: { kind: 'exited', code: 0 }, agentSessionId: 'fresh-session' })
    // A turn without a warm key leaves no folders, and no longer counts as active
    await expect.poll(() => readdir(join(dataDir, 'agents', 'reins', 'work'))).toEqual([])
    expect(capability.activeRuns()).toEqual([])
  })

  it('answers the next turn with the warm process, and kills it once idle', async () => {
    const warm = { key: 'conversation-1', idleSeconds: 300 }
    capability.onMessage(turn({ warm }))
    await finish('t1')
    capability.onMessage(turn({ turnId: 't2', warm, prompt: 'again', resumeSessionId: 'fresh-session' }))
    const second = await finish('t2')

    const [first] = await calls()
    expect(await calls()).toHaveLength(1)
    expect(replies(second)).toEqual([`Answered again in ${first!.pid}`])
    expect(second.at(-1)).toMatchObject({ exit: { kind: 'exited', code: 0 } })

    // Idle for longer than the next turn allows: it goes, and the turn after resumes cold
    capability.onMessage(turn({ turnId: 't3', warm: { ...warm, idleSeconds: 0.5 }, prompt: 'third', resumeSessionId: 'fresh-session', systemPrompt: 'Changed' }))
    await finish('t3')
    await expect.poll(processesLeft).toEqual([])
    capability.onMessage(turn({ turnId: 't4', warm, prompt: 'fourth', resumeSessionId: 'fresh-session', systemPrompt: 'Changed' }))
    const fourth = await finish('t4')
    const log = await calls()
    expect(log).toHaveLength(3)
    expect(log[2]!.args).toEqual(expect.arrayContaining(['--resume', 'fresh-session']))
    expect(replies(fourth)).toEqual([`Answered fourth in ${log[2]!.pid}`])
  })

  it('restarts a warm CLI with the new model and the existing session', async () => {
    const warm = { key: 'conversation-1', idleSeconds: 300 }
    capability.onMessage(turn({ warm, model: 'opus' }))
    await finish('t1')
    capability.onMessage(turn({ turnId: 't2', warm, model: 'sonnet', resumeSessionId: 'fresh-session' }))
    await finish('t2')
    capability.onMessage(turn({ turnId: 't3', warm, model: null, resumeSessionId: 'fresh-session' }))
    await finish('t3')
    const log = await calls()
    expect(log).toHaveLength(3)
    expect(log[0]!.args).toEqual(expect.arrayContaining(['--model', 'opus']))
    expect(log[1]!.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--resume', 'fresh-session']))
    expect(log[2]!.args).not.toContain('--model')
    expect(log[2]!.args).toEqual(expect.arrayContaining(['--resume', 'fresh-session']))
  })

  it('surfaces a rejected Antigravity model as the turn failure', async () => {
    const rejection = await readFile(new URL('../fixtures/antigravity/model-error.jsonl', import.meta.url), 'utf8')
    const agy = join(dirname(dataDir), 'agy')
    await writeFile(agy, `#!/usr/bin/env node
process.stdin.resume()
console.log(${JSON.stringify(rejection)})`, { mode: 0o755 })
    capability.onMessage(turn({ runtime: 'antigravity', model: 'no-such-model' }))
    const messages = await finish('t1')
    expect(messages.at(-1)).toMatchObject({ exit: { kind: 'error', message: expect.stringContaining('no-such-model') } })
  })

  it('starts a fresh session with the fallback prompt when the old one cannot be resumed', async () => {
    capability.onMessage(turn({ resumeSessionId: 'lost-session', fallbackPrompt: 'The conversation so far' }))
    const messages = await finish('t1')

    const log = await calls()
    expect(log).toHaveLength(2)
    expect(log[1]!.args).not.toContain('--resume')
    expect(messages.filter(m => m.type === 'agent.started')).toEqual([expect.objectContaining({ agentSessionId: 'fresh-session', resumeFailed: true })])
    expect(replies(messages)).toEqual([`Answered The conversation so far in ${log[1]!.pid}`])
    expect(messages.at(-1)).toMatchObject({ exit: { kind: 'exited', code: 0 }, agentSessionId: 'fresh-session' })
  })

  it('forwards a tool call to the app and gives the agent its answer', async () => {
    const tool = { app: 'factory', name: 'get_task', description: 'One task', inputSchema: { type: 'object', properties: { taskRef: { type: 'string' } }, required: ['taskRef'] }, confirm: 'never' as const }
    capability.onMessage(turn({ runtime: 'fake', prompt: 'call get_task', tools: [tool] }))
    await expect.poll(() => sent.find(m => m.type === 'tool.call')).toMatchObject({ turnId: 't1', epoch: 1, tool: 'get_task', input: { taskRef: 'COR-1' } })
    const call = sent.find(m => m.type === 'tool.call')!
    capability.onMessage({ type: 'tool.result', callId: 'callId' in call ? call.callId : '', ok: true, result: { title: 'Fix the login' } })
    const messages = await finish('t1')

    expect(replies(messages).join()).toContain('Fix the login')
  })

  it('reads a file input from the agent\'s folder and sends it with the call (D39)', async () => {
    const tool = { app: 'factory', name: 'upload_media', description: 'Upload', inputSchema: { type: 'object', properties: { path: { 'type': 'string', 'x-corral-file': true } }, required: ['path'] }, confirm: 'never' as const }
    capability.onMessage(turn({ runtime: 'fake', prompt: 'upload shot.png', tools: [tool] }))
    await expect.poll(() => sent.find(m => m.type === 'tool.call')).toMatchObject({
      tool: 'upload_media',
      input: { path: expect.stringMatching(/shot\.png$/), file: { fileName: 'shot.png', contentType: 'image/png', dataBase64: PNG.toString('base64') } }
    })
    const call = sent.find(m => m.type === 'tool.call')!
    capability.onMessage({ type: 'tool.result', callId: 'callId' in call ? call.callId : '', ok: true, result: { markdown: '![shot](attachment:x)' } })
    await finish('t1')
  })

  it('stops a turn the app stops, with the processes it started', async () => {
    // A warm session's process, which reads the prompt and never answers
    capability.onMessage(turn({ prompt: 'hang', warm: { key: 'conversation-1', idleSeconds: 300 } }))
    await expect.poll(() => sent.some(m => m.type === 'agent.started')).toBe(true)
    capability.onMessage({ type: 'agent.stop', turnId: 't1', reason: 'The human stopped it' })
    const messages = await finish('t1')

    expect(messages.at(-1)).toMatchObject({ exit: { kind: 'stopped', reason: 'The human stopped it' } })
    await expect.poll(processesLeft).toEqual([])
  })

  it('works in a checkout at the ref, and discards what a turn changed there before the next', async () => {
    const origin = join(dirname(dataDir), 'origin')
    const workspace = { kind: 'checkout' as const, repository: TEST_REPOSITORY, ref: 'main' }
    const warm = { key: 'conversation-1', idleSeconds: 0 }
    capability.onMessage(turn({ prompt: 'scribble', workspace, warm }))
    await finish('t1')
    const [call] = await calls()
    const head = async () => (await git(['rev-parse', 'HEAD'], call!.cwd)).stdout.trim()
    expect(await head()).toBe((await git(['rev-parse', 'main'], origin)).stdout.trim())

    await writeFile(join(origin, 'NEW.md'), 'Fresh\n')
    await git(['add', 'NEW.md'], origin)
    await git(['commit', '--quiet', '-m', 'New file'], origin)
    capability.onMessage(turn({ turnId: 't2', prompt: 'look', workspace, warm, resumeSessionId: 'fresh-session' }))
    await finish('t2')

    expect((await calls())[1]!.cwd).toBe(call!.cwd)
    expect(await head()).toBe((await git(['rev-parse', 'main'], origin)).stdout.trim())
    expect((await git(['status', '--porcelain'], call!.cwd)).stdout).toBe('')
  })

  it('sweeps a conversation\'s kept checkout once it has been idle long enough, and not before', async () => {
    const workspace = { kind: 'checkout' as const, repository: TEST_REPOSITORY, ref: 'main' }
    capability.onMessage(turn({ workspace, warm: { key: 'old', idleSeconds: 0 } }))
    await finish('t1')
    capability.onMessage(turn({ turnId: 't2', workspace, warm: { key: 'recent', idleSeconds: 0 } }))
    await finish('t2')
    const [old, recent] = (await calls()).map(call => call.cwd)
    const longAgo = new Date(Date.now() - IDLE_WORKSPACE_MS - 60_000)
    await utimes(old!, longAgo, longAgo)

    await sweepIdleWorkspaces(dataDir, 'reins', () => false)

    const worktrees = (await git(['worktree', 'list', '--porcelain'], recent!)).stdout
    expect(worktrees).not.toContain(old!)
    expect(worktrees).toContain(recent!)
    await expect(readdir(old!)).rejects.toThrow()

    // In use, it stays however old it looks
    await utimes(recent!, longAgo, longAgo)
    await sweepIdleWorkspaces(dataDir, 'reins', path => path.endsWith('w-recent'))
    expect(await readdir(recent!)).not.toEqual([])
  })

  it('keeps what it could not send and replays it in order once Stable welcomes the runner again', async () => {
    up = false
    capability.onDisconnected?.()
    capability.onMessage(turn())
    await expect.poll(async () => (await calls().catch(() => [])).length).toBe(1)
    await expect.poll(processesLeft).toEqual([])
    // Still active until its end has gone out
    expect(capability.activeRuns()).toEqual([{ runId: 't1', leaseEpoch: 1 }])
    expect(sent).toEqual([])

    up = true
    capability.onWelcome?.(null)
    const messages = await finish('t1')
    expect(messages[0]!.type).toBe('agent.started')
    expect(replies(messages)).toHaveLength(1)
    expect(messages.at(-1)!.type).toBe('agent.ended')
    expect(capability.activeRuns()).toEqual([])
  })

  it('answers an ask job without taking a turn', async () => {
    capability.onMessage({ type: 'job.request', jobId: 'j1', job: { kind: 'ask', runtime: 'fake', prompt: 'the chat', model: null, timeoutMs: 1000 } })
    await expect.poll(() => sent).toEqual([{ type: 'job.result', jobId: 'j1', ok: true, result: { kind: 'ask', text: 'A title for the chat' } }])
  })
})
