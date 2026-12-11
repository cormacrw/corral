import type { RunEvent } from '@corral/stable-protocol/events'

type UsageEvent = Extract<RunEvent, { type: 'usage' }>

// Each process counts from zero, but the app stores the run's total: usage
// so far, and what the run's earlier processes had reached
export function runUsage(agent: { usage: UsageEvent | null, usageBase: UsageEvent | null }, usage: UsageEvent): UsageEvent {
  const base = agent.usageBase
  const hasCacheWrite = usage.cacheWriteTokens !== undefined || base?.cacheWriteTokens !== undefined
  agent.usage = {
    ...usage,
    inputTokens: usage.inputTokens + (base?.inputTokens ?? 0),
    cacheReadTokens: usage.cacheReadTokens + (base?.cacheReadTokens ?? 0),
    outputTokens: usage.outputTokens + (base?.outputTokens ?? 0),
    ...(hasCacheWrite ? { cacheWriteTokens: (usage.cacheWriteTokens ?? 0) + (base?.cacheWriteTokens ?? 0) } : {})
  }
  return agent.usage
}
