import { AGENT_MCP_SERVER, AGENT_TOOL_CALL_TIMEOUT_MS, type AgentAppMessage, type AgentRunnerMessage, type AppToolSpec } from '@corral/stable-protocol/agent'
import { randomBytes, randomUUID } from 'node:crypto'
import type { McpServer } from '../agent-runtime.ts'
import { fileInputs, withFile } from '../media-file.ts'
import { appTool, type ToolOutcome, type ToolServer } from '../tool-server.ts'

// A turn's tools: exactly the specs the app sent with it, served over the
// turn's MCP route, each call forwarded to the app as tool.call and answered
// by its tool.result

// What a call needs of the turn it belongs to
export interface ToolTurn {
  turnId: string
  epoch: number
  ended: boolean
  // Where a tool's file input may point: the agent's working and scratch folders
  paths: { cwd: string, scratchDir: string }
  outbox: { note(text: string): void }
}

// Codex gives up on a tool call after 60 s of its own unless told otherwise
const MCP_TOOL_TIMEOUT_SECONDS = AGENT_TOOL_CALL_TIMEOUT_MS / 1000 + 30

export class TurnTools {
  #app: string
  #send: (message: AgentRunnerMessage) => boolean
  #server: ToolServer
  #pending = new Map<string, { resolve: (outcome: ToolOutcome) => void, timer: NodeJS.Timeout }>()

  constructor(app: string, send: (message: AgentRunnerMessage) => boolean, server: ToolServer) {
    this.#app = app
    this.#send = send
    this.#server = server
  }

  // Serves the specs at a new secret path until unregistered. Each call goes
  // to the turn `current` names: a warm process outlives its turns.
  serve(specs: readonly AppToolSpec[], current: () => ToolTurn | null): { mcpServers: Record<string, McpServer>, unregister: () => void } {
    const secret = randomBytes(24).toString('base64url')
    // A tool input marked as a file is read here and sent as `file` (D39)
    const files = new Map(specs.map(spec => [spec.name, fileInputs(spec.inputSchema)]))
    const unregister = this.#server.serve(secret, {
      server: AGENT_MCP_SERVER,
      tools: specs.map(appTool),
      handler: async (tool, input) => {
        const turn = current()
        if (!turn || turn.ended) return { ok: false, error: 'This turn is over. Stop working.' }
        const names = files.get(tool) ?? []
        if (names.length === 0) return this.#forward(turn, tool, input)
        const read = await withFile(input, names, [turn.paths.cwd, turn.paths.scratchDir], text => turn.outbox.note(text))
        if (!read.ok) return read
        return turn.ended ? { ok: false, error: 'This turn is over. Stop working.' } : this.#forward(turn, tool, read.result)
      }
    })
    return { mcpServers: { [AGENT_MCP_SERVER]: { type: 'http', url: this.#server.url(secret), toolTimeoutSeconds: MCP_TOOL_TIMEOUT_SECONDS } }, unregister }
  }

  answered(message: Extract<AgentAppMessage, { type: 'tool.result' }>): void {
    const pending = this.#pending.get(message.callId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.#pending.delete(message.callId)
    pending.resolve(message.ok ? { ok: true, result: message.result } : { ok: false, error: message.error })
  }

  // A tool.result can't come back on the next socket, so nothing waits for one
  connectionLost(): void {
    for (const [callId, pending] of this.#pending) {
      clearTimeout(pending.timer)
      this.#pending.delete(callId)
      pending.resolve({ ok: false, error: this.#unreachable() })
    }
  }

  #unreachable(): string {
    return `Corral's ${this.#app} app is unreachable right now. Wait a moment and try again.`
  }

  #forward(turn: ToolTurn, tool: string, input: unknown): Promise<ToolOutcome> {
    const callId = randomUUID()
    if (!this.#send({ type: 'tool.call', turnId: turn.turnId, epoch: turn.epoch, callId, tool, input })) return Promise.resolve({ ok: false, error: this.#unreachable() })
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(callId)
        resolve({ ok: false, error: `Corral's ${this.#app} app did not answer in time. Try again.` })
      }, AGENT_TOOL_CALL_TIMEOUT_MS)
      this.#pending.set(callId, { resolve, timer })
    })
  }
}
