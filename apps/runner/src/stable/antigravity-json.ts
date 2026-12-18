import { LIMIT_TEXT, parseJsonLine, parseResetTime, resultText, type ParsedLine } from './parsed-line.ts'

// Turns `agy --print --output-format stream-json` lines into Corral's
// runtime-neutral RunEvents (agent-runtime-and-auth.md rule 7), the same shape
// StreamJsonParser gives for Claude Code. One parser per process.
//
// The Antigravity CLI prints an init line with the conversation (its session),
// then step_update lines, each one step of the conversation by step_index: the
// user's input, an agent response streamed as text_delta pieces, or a tool
// call, which comes ACTIVE and again DONE with its output. Each finished agent
// response carries that model call's usage, where input_tokens leaves out the
// cached ones and output_tokens already includes thinking. A result line ends
// the run.

interface AgyUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
}

interface AgyStep {
  conversation_id?: string
  step_index?: number
  state?: string
  step_type?: string
  text_delta?: string
  thinking_delta?: string
  tool_name?: string
  tool_info?: { name?: string, parameters?: Record<string, unknown>, output?: unknown, error?: unknown }
  error?: unknown
  usage?: AgyUsage
}

interface AgyLine {
  event?: string
  conversation_id?: string
  step_update?: AgyStep
  result?: { conversation_id?: string, status?: string, response?: string, error?: unknown, message?: string }
  error?: unknown
  message?: string
}

export class AntigravityJsonParser {
  #inputTokens = 0
  #cacheReadTokens = 0
  #outputTokens = 0
  #text = new Map<number, string>()
  #thinking = new Map<number, string>()
  #started = new Set<number>()
  #lastMessage = ''
  #lastError = ''
  sessionId: string | null = null
  #quietResumeOf: string | null

  constructor(options: { quietResumeOf?: string | null } = {}) {
    this.#quietResumeOf = options.quietResumeOf ?? null
  }

  parse(line: string): ParsedLine {
    const { out, data } = parseJsonLine<AgyLine>(line)
    if (!data) return out

    switch (data.event) {
      case 'init': {
        const id = data.conversation_id
        if (!id) return out
        out.sessionId = id
        if (this.sessionId) return out
        this.sessionId = id
        if (this.#quietResumeOf !== id) out.events.push({ type: 'system', text: 'Session started (Antigravity)' })
        return out
      }

      case 'step_update':
        if (data.step_update) this.#step(data.step_update, out)
        return out

      case 'result': {
        const result = data.result ?? {}
        if (!result.status || result.status === 'SUCCESS') {
          out.result = { isError: false, text: result.response ?? this.#lastMessage }
          return out
        }
        const text = errorText(result.error) || result.message || result.response || this.#lastError || result.status
        this.#failed(text, out)
        return out
      }

      case 'error': {
        const text = errorText(data.error) || data.message || ''
        this.#lastError = text
        if (text) out.events.push({ type: 'system', text })
        out.rateLimit = usageLimit(text)
        return out
      }

      default:
        return out
    }
  }

  #step(step: AgyStep, out: ParsedLine): void {
    const index = step.step_index ?? -1
    const done = step.state !== 'ACTIVE'
    switch (step.step_type) {
      case 'agent_response': {
        if (step.thinking_delta) this.#thinking.set(index, (this.#thinking.get(index) ?? '') + step.thinking_delta)
        if (step.text_delta) this.#text.set(index, (this.#text.get(index) ?? '') + step.text_delta)
        if (!done) return
        const thinking = this.#thinking.get(index)
        if (thinking?.trim()) out.events.push({ type: 'thinking', text: thinking })
        const text = this.#text.get(index)
        if (text?.trim()) {
          this.#lastMessage = text.trim()
          out.events.push({ type: 'message', text: this.#lastMessage })
        }
        this.#thinking.delete(index)
        this.#text.delete(index)
        if (step.usage) {
          this.#inputTokens += Math.max(0, step.usage.input_tokens ?? 0)
          this.#cacheReadTokens += Math.max(0, step.usage.cache_read_tokens ?? 0)
          this.#outputTokens += Math.max(0, step.usage.output_tokens ?? 0)
          out.events.push({ type: 'usage', inputTokens: this.#inputTokens, cacheReadTokens: this.#cacheReadTokens, outputTokens: this.#outputTokens })
        }
        const error = errorText(step.error)
        if (error) this.#note(error, out)
        return
      }
      case 'tool': {
        const id = `step-${index}`
        if (!this.#started.has(index)) {
          this.#started.add(index)
          out.events.push({ type: 'tool_call', id, ...toolCall(step) })
        }
        if (!done) return
        const error = errorText(step.tool_info?.error) || errorText(step.error)
        const failed = Boolean(error) || /^(ERROR|FAILED|CANCEL)/i.test(step.state ?? '')
        out.events.push({ type: 'tool_result', id, output: error || resultText(step.tool_info?.output), isError: failed })
        return
      }
      default: {
        const error = errorText(step.error)
        if (error) this.#note(error, out)
      }
    }
  }

  // A step error: a usage limit says so, anything else stays visible
  #note(text: string, out: ParsedLine): void {
    this.#lastError = text
    out.rateLimit = usageLimit(text)
    out.events.push({ type: 'system', text })
  }

  #failed(text: string, out: ParsedLine): void {
    out.result = { isError: true, text }
    out.rateLimit = usageLimit(text)
    if (out.rateLimit) out.events.push({ type: 'system', text: `Usage limit hit${out.rateLimit.resetsAt ? `; resets at ${out.rateLimit.resetsAt}` : ''}` })
    else out.events.push({ type: 'system', text: `The agent ended with an error${text && text !== this.#lastError ? `: ${text}` : ''}` })
  }
}

// Named like Claude Code's tools where one matches, so the transcript
// describes them the same way (web's tool-steps.ts)
function toolCall(step: AgyStep): { tool: string, input: unknown } {
  const name = step.tool_info?.name ?? step.tool_name ?? 'tool'
  const p = step.tool_info?.parameters ?? {}
  const path = p.AbsolutePath ?? p.TargetFile ?? p.Path ?? p.File ?? ''
  switch (name) {
    case 'run_command':
      return { tool: 'Bash', input: { command: p.CommandLine ?? '', cwd: p.Cwd } }
    case 'read_file':
    case 'view_file':
      return { tool: 'Read', input: { file_path: path } }
    case 'write_file':
    case 'write_to_file':
      return { tool: 'Write', input: { file_path: path } }
    case 'replace_file_content':
    case 'multi_replace_file_content':
    case 'sed_file':
      return { tool: 'Edit', input: { file_path: path } }
    case 'grep_search':
      return { tool: 'Grep', input: { pattern: p.Query ?? p.Pattern ?? '', path: p.SearchPath ?? p.SearchDirectory } }
    case 'find_by_name':
      return { tool: 'Glob', input: { pattern: p.Pattern ?? '', path: p.SearchDirectory } }
    case 'search_web':
      return { tool: 'WebSearch', input: { query: p.query ?? p.Query ?? '' } }
    case 'read_url_content':
      return { tool: 'WebFetch', input: { url: p.Url ?? p.url ?? '' } }
    case 'call_mcp_tool': {
      const server = p.ServerName ?? p.server ?? p.Server ?? ''
      const tool = p.ToolName ?? p.tool ?? p.Tool ?? p.name ?? ''
      return { tool: `mcp__${String(server)}__${String(tool)}`, input: p.Arguments ?? p.arguments ?? p.Args ?? p }
    }
    default:
      return { tool: name, input: p }
  }
}

function errorText(error: unknown): string {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message)
  return JSON.stringify(error)
}

// Google's quota errors say RESOURCE_EXHAUSTED or "quota" as well as the usual wording
const AGY_LIMIT_TEXT = /resource.?exhausted|quota|\b429\b/i

function usageLimit(text: string): { resetsAt: string | null } | null {
  if (!text || !(LIMIT_TEXT.test(text) || AGY_LIMIT_TEXT.test(text))) return null
  return { resetsAt: parseAgyResetTime(text) }
}

// "retry in 3h12m", "resets in 45 minutes", "retryDelay": "30s", or any of
// the forms parseResetTime reads. Null when it gives no time (D3).
export function parseAgyResetTime(text: string, now = new Date()): string | null {
  const relative = /(?:\bin|\bafter|retryDelay"?:?\s*"?)\s*((?:\d+(?:\.\d+)?\s*(?:days?|hours?|minutes?|mins?|seconds?|secs?|d|h|m|s)[\s,]*(?:and\s+)?)+)/i.exec(text)
  if (relative) {
    const units: Record<string, number> = { d: 86_400, h: 3_600, m: 60, s: 1 }
    let seconds = 0
    for (const [, n, unit] of relative[1]!.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) seconds += Number(n) * units[unit!.toLowerCase()]!
    if (seconds > 0) return new Date(now.getTime() + Math.round(seconds * 1000)).toISOString()
  }
  return parseResetTime(text, now)
}
