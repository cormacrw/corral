import { queryOptions } from '@tanstack/vue-query'
import type { CreatedMcpToken, CreateMcpTokenInput } from '@corral/contracts'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'
import { api } from '#layers/factory/app/queries/api'
import { defineMutation } from './dependencies'
import { keys } from './keys'

// Settings → MCP (D37): where agents outside Corral connect, what a token can
// grant, and the tokens. Only this page changes them, so nothing streams.
export const mcpSettingsQuery = () => queryOptions({ queryKey: keys.mcp.settings(), queryFn: () => api.mcp.settings(), staleTime: POLL_STALE_MS })
export const mcpTokensQuery = () => queryOptions({ queryKey: keys.mcp.tokens(), queryFn: () => api.mcp.tokens(), staleTime: POLL_STALE_MS })

export const createMcpToken = defineMutation<CreatedMcpToken, CreateMcpTokenInput>({
  mutationFn: input => api.mcp.create(input),
  invalidates: [keys.mcp.tokens()]
})
export const revokeMcpToken = defineMutation<unknown, string>({
  mutationFn: id => api.mcp.revoke(id),
  invalidates: [keys.mcp.tokens()]
})
