import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeOptions } from './agent-runtime.ts'
import { antigravityArgs, antigravityRuntime, askAnswer, INSTRUCTIONS_FILE } from './antigravity.ts'
import type { ParsedLine } from './parsed-line.ts'

const corral = { corral: { type: 'http', url: 'http://127.0.0.1:4321/runs/secret', toolTimeoutSeconds: 450 } }

describe('antigravityArgs', () => {
  it('reads the prompt as stream-json, skips approvals and adds the scratch folder', () => {
    const args = antigravityArgs({ model: null, resumeSessionId: null, scratchDir: '/scratch' })
    expect(args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--output-format', 'stream-json', '--dangerously-skip-permissions']))
    expect(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2)).toEqual(['--add-dir', '/scratch'])
    expect(args).not.toContain('--model')
    expect(args).not.toContain('--conversation')
  })

  it('passes the model and the conversation to resume', () => {
    const args = antigravityArgs({ model: 'Gemini 4 Neon (High)', resumeSessionId: 'c1', scratchDir: '/scratch' })
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'Gemini 4 Neon (High)'])
    expect(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2)).toEqual(['--conversation', 'c1'])
  })
})

describe('the agy process', () => {
  let dir: string
  let cwd: string
  let scratch: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'corral-agy-'))
    cwd = await mkdtemp(join(dir, 'cwd-'))
    scratch = await mkdtemp(join(dir, 'scratch-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  // Stands in for `agy`: answers with the length and start of the message it read
  async function fakeAgy(): Promise<string> {
    const bin = join(dir, 'agy')
    await writeFile(bin, `#!/usr/bin/env node
let input = ''
process.stdin.on('data', chunk => (input += chunk)).on('end', () => {
  const content = JSON.parse(input.trim()).message.content
  console.log(JSON.stringify({ event: 'init', conversation_id: 'c1', init: {} }))
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: content.length + ' ' + content.slice(0, 4) } }))
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: content.length + ' ' + content.slice(0, 4) } }))
})
`)
    await chmod(bin, 0o755)
    return bin
  }

  function options(prompt: string, systemPrompt: string, onLine: RuntimeOptions['onLine'] = () => {}): RuntimeOptions {
    return { cwd, scratchDir: scratch, noRepository: false, systemPrompt, mcpServers: corral, model: null, resumeSessionId: null, quietResume: false, gitAuthor: null, prompt, onLine }
  }

  async function run(prompt: string) {
    const runtime = antigravityRuntime({ bin: await fakeAgy(), home: dir })
    const texts: string[] = []
    const opts = options(prompt, 'Role', (_raw: string, parsed: ParsedLine) => texts.push(...parsed.events.flatMap(e => e.type === 'message' ? [e.text] : [])))
    await runtime.spawn(await runtime.prepare!(opts)).exited
    return texts
  }

  it('gets the prompt on stdin', async () => {
    expect(await run('Do the task')).toEqual(['11 Do t'])
  })

  // One argument is limited to 128 KiB on Linux
  it('takes a prompt too long to be an argument', async () => {
    expect(await run('Long'.repeat(100_000))).toEqual(['400000 Long'])
  })

  it('writes the instructions and MCP servers into the scratch folder, not the checkout', async () => {
    await writeFile(join(cwd, 'CLAUDE.md'), '# House rules')
    const runtime = antigravityRuntime({ bin: 'agy', home: dir })
    await runtime.prepare!(options('x', 'Role'))
    const agentsMd = await readFile(join(scratch, 'AGENTS.md'), 'utf8')
    expect(agentsMd).toMatch(/^Role/)
    expect(agentsMd).toContain('# House rules')
    expect(JSON.parse(await readFile(join(scratch, '.agents', 'mcp_config.json'), 'utf8'))).toEqual({
      mcpServers: { corral: { serverUrl: 'http://127.0.0.1:4321/runs/secret', timeoutSeconds: 450 } }
    })
    await expect(readFile(join(cwd, 'AGENTS.md'), 'utf8')).rejects.toThrow()
  })

  it('leaves CLAUDE.md out when the repo has an AGENTS.md, which agy reads itself', async () => {
    await writeFile(join(cwd, 'CLAUDE.md'), '# House rules')
    await writeFile(join(cwd, 'AGENTS.md'), '# Agent rules')
    const runtime = antigravityRuntime({ bin: 'agy', home: dir })
    await runtime.prepare!(options('x', 'Role'))
    expect(await readFile(join(scratch, 'AGENTS.md'), 'utf8')).toBe('Role')
  })

  // agy loads at most 24,000 bytes of one instruction file
  it('points AGENTS.md at a file of its own for long instructions', async () => {
    const runtime = antigravityRuntime({ bin: 'agy', home: dir })
    const long = 'Rule. '.repeat(10_000)
    await runtime.prepare!(options('x', long))
    expect(await readFile(join(scratch, INSTRUCTIONS_FILE), 'utf8')).toBe(long)
    expect(await readFile(join(scratch, 'AGENTS.md'), 'utf8')).toContain(join(scratch, INSTRUCTIONS_FILE))
  })
})

describe('askAnswer', () => {
  it('reads the result line', () => {
    const output = [
      JSON.stringify({ event: 'init', conversation_id: 'c1', init: {} }),
      JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'A title\n' } })
    ].join('\n')
    expect(askAnswer(output)).toBe('A title')
  })

  it('throws on an error result', () => {
    expect(() => askAnswer(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'bad model' } }))).toThrow('bad model')
  })
})
