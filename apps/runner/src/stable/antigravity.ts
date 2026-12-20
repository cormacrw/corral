import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentProcess, askOnce, startProcess } from './agent-process.ts'
import type { AgentProcess, AgentRuntime, McpServer, RuntimeOptions, SessionOptions } from './agent-runtime.ts'
import { AntigravityJsonParser } from './antigravity-json.ts'
import { CLI_DETECT_TIMEOUT_MS, exec } from './exec.ts'
import { withProjectDocs } from './util.ts'

// The Antigravity AgentRuntime adapter (agent-runtime-and-auth.md), for
// Google's Antigravity CLI (`agy`). It uses the login agy keeps for itself,
// which Corral never reads or sets (D2). Like Codex it runs one prompt to the
// end: its stream-json input takes the next prompt only after the last one's
// result, so there is no mid-run message and no warm session (D9).
//
// agy has no flag for a system prompt or a run's own MCP servers. It does
// read AGENTS.md and .agents/mcp_config.json in every workspace folder, so
// the adapter writes both into the run's scratch folder and adds that folder
// to the workspace with --add-dir. Nothing goes into the checkout, and
// nothing into agy's own config, which concurrent runs would share.

interface AntigravityConfig {
  bin: string
  // agy's own folder, ~/.gemini/antigravity-cli; it reads user skills from its skills/
  home: string
}

// The project instruction files agy reads from the workspace itself
const SELF_READ_DOCS = ['AGENTS.md', 'GEMINI.md', '.agents/AGENTS.md', '.agents/GEMINI.md']

// agy loads at most 24,000 bytes of one instruction file. Longer instructions
// go in a file of their own that AGENTS.md tells the agent to read first.
const MAX_AGENTS_MD_BYTES = 20_000
export const INSTRUCTIONS_FILE = 'corral-instructions.md'

// The registry's entry for runtime id 'antigravity'
export function antigravityRuntime(config: AntigravityConfig): AgentRuntime {
  return {
    id: 'antigravity',
    skillsDir: join(config.home, 'skills'),
    async prepare(options) {
      await writeWorkspaceFiles(options.scratchDir, await withProjectDocs(options.cwd, options.systemPrompt, SELF_READ_DOCS), options.mcpServers)
      return options
    },
    spawn: options => spawnAntigravity(config.bin, options),
    // Never runs `agy login` itself: the human signs in inside the container (D2).
    // Only the exit code is used; the status line names the account.
    async detect() {
      const version = await exec(config.bin, ['--version'], { timeoutMs: CLI_DETECT_TIMEOUT_MS })
      if (version.code !== 0) return { version: null, signedIn: version.code === null ? null : false }
      const status = await exec(config.bin, ['login', '--status'], { timeoutMs: CLI_DETECT_TIMEOUT_MS })
      return { version: version.stdout.trim(), signedIn: status.code === null ? null : status.code === 0 }
    },
    // No flag turns agy's tools off; without --dangerously-skip-permissions a
    // headless run is refused anything that needs approval
    async ask(prompt, { model, timeoutMs }) {
      const output = await askOnce(config.bin, [...STREAM_ARGS, ...(model ? ['--model', model] : [])], userLine(prompt), timeoutMs)
      return askAnswer(output)
    }
  }
}

const STREAM_ARGS = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands']

// The prompt goes on stdin as one stream-json message, since Linux limits one
// argument to 128 KiB and a session reseeded from its history can pass that.
// agy answers it and exits once stdin closes. No approval prompts, like
// bypassPermissions for Claude: the runner (and its container) is the boundary.
export function antigravityArgs(options: Pick<SessionOptions, 'model' | 'resumeSessionId' | 'scratchDir'>): string[] {
  const args = [...STREAM_ARGS, '--dangerously-skip-permissions', '--add-dir', options.scratchDir]
  if (options.model) args.push('--model', options.model)
  if (options.resumeSessionId) args.push('--conversation', options.resumeSessionId)
  return args
}

export function userLine(prompt: string): string {
  return JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
}

// The instructions and MCP servers agy reads from the scratch folder. Written
// fresh for every run: a resumed conversation doesn't keep them.
export async function writeWorkspaceFiles(scratchDir: string, instructions: string, mcpServers: Record<string, McpServer>): Promise<void> {
  await mkdir(join(scratchDir, '.agents'), { recursive: true })
  let agentsMd = instructions
  if (Buffer.byteLength(instructions) > MAX_AGENTS_MD_BYTES) {
    const path = join(scratchDir, INSTRUCTIONS_FILE)
    await writeFile(path, instructions)
    agentsMd = `Your instructions for this run are in ${path}. Read the whole file before you do anything else, and follow it.`
  }
  await writeFile(join(scratchDir, 'AGENTS.md'), agentsMd)
  await writeFile(join(scratchDir, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: antigravityMcpServers(mcpServers) }))
}

// agy's mcp_config.json: `serverUrl` for a Streamable HTTP server, `command`
// and `args` for stdio. timeoutSeconds replaces its 180 s per call.
export function antigravityMcpServers(servers: Record<string, McpServer>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(servers).map(([name, server]) => [name, {
    ...(server.url ? { serverUrl: server.url } : {}),
    ...(server.command ? { command: server.command } : {}),
    ...(server.args ? { args: server.args } : {}),
    ...(server.toolTimeoutSeconds ? { timeoutSeconds: server.toolTimeoutSeconds } : {})
  }]))
}

function spawnAntigravity(bin: string, options: RuntimeOptions): AgentProcess {
  const parser = new AntigravityJsonParser({ quietResumeOf: options.quietResume ? options.resumeSessionId : null })
  const { child, exited } = startProcess({ bin, args: antigravityArgs(options), stdin: 'pipe', input: userLine(options.prompt), envToStrip: [], parser }, options)
  return agentProcess(child, exited)
}

// The answer on the run's result line, or what went wrong
export function askAnswer(output: string): string {
  const parser = new AntigravityJsonParser()
  let result: { isError: boolean, text: string } | null = null
  for (const line of output.split('\n')) result = parser.parse(line).result ?? result
  if (!result) throw new Error('agy gave no result')
  if (result.isError) throw new Error(result.text || 'agy ended with an error')
  const answer = result.text.trim()
  if (!answer) throw new Error('agy gave an empty answer')
  return answer
}
