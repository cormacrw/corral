import type { PatchReinsAgentInput, ReinsAgent } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME, type AgentRuntime } from '@corral/core'
import { schema, type Executor, type ReinsAgentRow } from '@corral/db'
import { asc, count, eq, ne, sql } from 'drizzle-orm'

const { reinsAgent, turns } = schema

// Juno, until someone names it otherwise
export const DEFAULT_AGENT_NAME = 'Juno'
const AGENT_LOCK = 4_217_003

// Reins' one agent (D36). Migration 0071 copied Factory's PM agent; a new
// database gets the default.
export async function ensureAgent(db: Executor): Promise<ReinsAgentRow> {
  const [existing] = await db.select().from(reinsAgent).orderBy(asc(reinsAgent.createdAt)).limit(1)
  if (existing) return existing
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${AGENT_LOCK})`)
    const [found] = await tx.select().from(reinsAgent).orderBy(asc(reinsAgent.createdAt)).limit(1)
    if (found) return found
    const [created] = await tx.insert(reinsAgent).values({ name: DEFAULT_AGENT_NAME, runtime: DEFAULT_AGENT_RUNTIME }).returning()
    return created!
  })
}

// A pause holds every turn back, and so does a usage limit until it resets (D3)
export function agentHeld(agent: Pick<ReinsAgentRow, 'paused' | 'pausedUntil'>, now: Date): boolean {
  return agent.paused || (agent.pausedUntil !== null && agent.pausedUntil > now)
}

export async function toReinsAgent(db: Executor, row: ReinsAgentRow): Promise<ReinsAgent> {
  const [live] = await db.select({ n: count() }).from(turns).where(ne(turns.state, 'ended'))
  return {
    id: row.id,
    name: row.name,
    runtime: row.runtime as AgentRuntime,
    model: row.model,
    paused: row.paused,
    pausedUntil: row.pausedUntil?.toISOString() ?? null,
    activeTurns: live?.n ?? 0
  }
}

export async function patchAgent(db: Executor, input: PatchReinsAgentInput, now = new Date()): Promise<ReinsAgentRow> {
  const agent = await ensureAgent(db)
  const [updated] = await db.update(reinsAgent).set({
    ...(input.name !== undefined && { name: input.name }),
    ...(input.runtime !== undefined && { runtime: input.runtime }),
    ...(input.model !== undefined && { model: input.model }),
    // Resuming also lifts a usage-limit hold: the human says to try again
    ...(input.paused !== undefined && { paused: input.paused, ...(!input.paused && { pausedUntil: null }) }),
    updatedAt: now
  }).where(eq(reinsAgent.id, agent.id)).returning()
  return updated!
}

// A usage limit pauses the agent until it resets; a later reset wins (D3)
export async function holdUntil(db: Executor, resetsAt: Date, now = new Date()): Promise<void> {
  const agent = await ensureAgent(db)
  await db.update(reinsAgent).set({
    pausedUntil: sql`greatest(coalesce(${reinsAgent.pausedUntil}, ${resetsAt}), ${resetsAt})`,
    updatedAt: now
  }).where(eq(reinsAgent.id, agent.id))
}
