import { CORRAL_MCP_SERVER, isDefinedTool, toolDefinition, toolRefusal, type AgentTool, type AppToolSpec, type DefinedTool } from '@corral/contracts'
import type { AgentRole } from '@corral/core'
import { appTool, ToolServer as McpToolServer, type ServedTool, type ToolOutcome } from '@corral/stable-runner/tool-server'

export type { ToolOutcome } from '@corral/stable-runner/tool-server'

// Factory's per-run MCP tools on the runner's tool server
// (@corral/stable-runner/tool-server): a role's own tools, plus other apps'
// from their JSON Schema specs for the PM (D35). Every call is forwarded to
// the server with the run's lease epoch by RunTools.

export type ToolHandler = (tool: AgentTool | string, input: Record<string, unknown>) => Promise<ToolOutcome>

export class ToolServer extends McpToolServer {
  // Exposes the given tools at a secret path until the returned function is called
  register(secret: string, role: AgentRole, handler: ToolHandler, tools: readonly DefinedTool[], appTools: readonly AppToolSpec[] = []): () => void {
    const served: ServedTool[] = tools.map((name) => {
      const definition = toolDefinition(role, name)
      // A board is read as data and can be long, so it goes out without indentation
      return { name, description: definition.description, inputSchema: definition.input, indent: name === 'list_tasks' ? undefined : 2 }
    })
    for (const spec of appTools) if (!isDefinedTool(spec.name)) served.push(appTool(spec))
    return this.serve(secret, {
      server: CORRAL_MCP_SERVER,
      tools: served,
      handler,
      // The SDK only says an unlisted tool wasn't found; name the role instead
      refuse: name => isDefinedTool(name) ? toolRefusal(role, name) : null
    })
  }
}
