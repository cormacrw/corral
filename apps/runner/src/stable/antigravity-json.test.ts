import type { RunEvent } from '@corral/stable-protocol/events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AntigravityJsonParser, parseAgyResetTime } from './antigravity-json.ts'
import type { ParsedLine } from './parsed-line.ts'

// Fixtures are real `agy --output-format stream-json` output (agy 1.5.28),
// with init's long tool list cut down
function parseFixture(name: string, parser = new AntigravityJsonParser()): ParsedLine[] {
  const text = readFileSync(join(import.meta.dirname, 'fixtures', 'antigravity', name), 'utf8')
  return text.split('\n').map(line => parser.parse(line))
}

const events = (lines: ParsedLine[]): RunEvent[] => lines.flatMap(line => line.events)
const step = (fields: Record<string, unknown>) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c1', ...fields } })

describe('AntigravityJsonParser', () => {
  it('turns a run with shell and file tools into tool calls, results, the answer and usage', () => {
    const lines = parseFixture('tools.jsonl')

    expect(lines[0]!.sessionId).toBe('11973087-b4cb-4f58-86dd-7cd4749958da')
    const all = events(lines)
    expect(all.filter(e => e.type !== 'usage')).toEqual([
      { type: 'system', text: 'Session started (Antigravity)' },
      { type: 'tool_call', id: 'step-2', tool: 'Bash', input: { command: 'ls', cwd: undefined } },
      { type: 'tool_result', id: 'step-2', output: expect.stringContaining('a.txt'), isError: false },
      { type: 'tool_call', id: 'step-4', tool: 'Read', input: { file_path: '/tmp/agy-probe/a.txt' } },
      { type: 'tool_result', id: 'step-4', output: '1 lines, 6 bytes', isError: false },
      { type: 'tool_call', id: 'step-6', tool: 'Write', input: { file_path: '/tmp/agy-probe/b.txt' } },
      { type: 'tool_result', id: 'step-6', output: '', isError: false },
      { type: 'message', text: 'done' }
    ])
    // Running totals, ending at the result line's own
    expect(all.filter(e => e.type === 'usage').at(-1)).toEqual({ type: 'usage', inputTokens: 17283, cacheReadTokens: 25955, outputTokens: 299 })
    expect(lines.at(-2)!.result).toEqual({ isError: false, text: 'done\n' })
  })

  it('names MCP calls like Claude Code does', () => {
    const parser = new AntigravityJsonParser()
    const parameters = { Arguments: { body: 'hi' }, ServerName: 'corral', ToolName: 'add_comment' }
    expect(parser.parse(step({ step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters } })).events)
      .toEqual([{ type: 'tool_call', id: 'step-4', tool: 'mcp__corral__add_comment', input: { body: 'hi' } }])
    expect(parser.parse(step({ step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters, error: { type: 'x', message: 'Comments are closed' } } })).events)
      .toEqual([{ type: 'tool_result', id: 'step-4', output: 'Comments are closed', isError: true }])
  })

  it('reports an error result as the end of the run', () => {
    const lines = parseFixture('model-error.jsonl')
    const result = lines.find(line => line.result)!
    expect(result.result).toEqual({ isError: true, text: expect.stringContaining('invalid model selection') })
    expect(result.rateLimit).toBeNull()
    expect(events(lines)).toEqual([{ type: 'system', text: expect.stringContaining('The agent ended with an error: invalid model selection') }])
  })

  it('reports a quota error as a usage limit', () => {
    const parser = new AntigravityJsonParser()
    const parsed = parser.parse(JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded, retry in 2h30m' } }))
    expect(parsed.result?.isError).toBe(true)
    expect(parsed.rateLimit).not.toBeNull()
  })

  it('adds no session note when quietly resuming the same conversation', () => {
    const parser = new AntigravityJsonParser({ quietResumeOf: 'c1' })
    const parsed = parser.parse(JSON.stringify({ event: 'init', conversation_id: 'c1', init: {} }))
    expect(parsed.sessionId).toBe('c1')
    expect(parsed.events).toEqual([])
  })

  it('keeps a line that is not JSON visible', () => {
    expect(new AntigravityJsonParser().parse('warning: something').events).toEqual([{ type: 'system', text: 'warning: something' }])
  })
})

describe('parseAgyResetTime', () => {
  const now = new Date('2026-12-12T10:00:00Z')
  it('reads a relative wait', () => {
    expect(parseAgyResetTime('Quota exceeded. Please retry in 2h30m.', now)).toBe('2026-12-12T12:30:00.000Z')
    expect(parseAgyResetTime('"retryDelay": "45s"', now)).toBe('2026-12-12T10:00:45.000Z')
  })
  it('gives null when there is no time', () => {
    expect(parseAgyResetTime('quota exceeded', now)).toBeNull()
  })
})
