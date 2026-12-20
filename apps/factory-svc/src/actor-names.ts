import { schema, type Executor } from '@corral/db'
import { isUuid, isViaPm, type Actor, type AgentRole, type RunOutcome } from '@corral/core'
import type { TransitionEventName } from '@corral/contracts'
import { eq, inArray } from 'drizzle-orm'
import { findPmAgent } from './pm-agent.ts'

const { agents, runs } = schema

// What an audit entry is attributed by
export interface AuditRow { actor: Actor, action: string, detail: unknown }

// Transitions the server makes because of what an agent reported: a
// submission, a review verdict, or the agent saying it can't go on. Every
// other event stays the server's, including new ones until they're added here.
const AGENT_CAUSED_EVENTS: readonly string[] = [
  'pr_opened', 'pr_updated', 'pr_rebased', 'commit_submitted', 'findings_reported', 'design_submitted',
  'review_approved', 'approval_carried', 'changes_requested', 'blocked', 'stuck'
] satisfies readonly TransitionEventName[]

// A run that ended this way ended by itself: the pause of D3 and a failure aren't the agent's report
const NOT_REPORTED: readonly string[] = ['failed', 'rate_limited'] satisfies readonly RunOutcome[]

// The run whose agent an entry is shown under, for an entry the server or
// scheduler recorded because of that agent's work (D10). The stored actor
// stays who was authorized. Null for everything they did on their own.
export function causingRunId({ actor, action, detail }: AuditRow): string | null {
  if (actor.kind !== 'system') return null
  const d = (detail ?? {}) as { runId?: unknown, event?: unknown, state?: unknown, outcome?: unknown }
  if (typeof d.runId !== 'string' || !isUuid(d.runId)) return null
  const caused = action === 'task.claimed'
    || (action === 'task.transition' && typeof d.event === 'string' && AGENT_CAUSED_EVENTS.includes(d.event))
    || (action === 'run.ended' && d.state === 'completed' && typeof d.outcome === 'string' && !NOT_REPORTED.includes(d.outcome))
  return caused ? d.runId : null
}

interface Naming {
  pm: string | null
  byRun: Map<string, { name: string, role: AgentRole }>
}

const actorRunIds = (actors: Actor[]) => actors.flatMap(a => a.kind === 'agent' && a.role !== 'pm' && isUuid(a.runId) ? [a.runId] : [])

async function loadNaming(db: Executor, actors: Actor[], runIds: string[]): Promise<Naming> {
  const ids = [...new Set(runIds)]
  const [pmAgent, runRows] = await Promise.all([
    actors.some(isViaPm) ? findPmAgent(db) : null,
    ids.length > 0 ? db.select({ id: runs.id, name: agents.name, role: runs.role }).from(runs).innerJoin(agents, eq(agents.id, runs.agentId)).where(inArray(runs.id, ids)) : []
  ])
  return { pm: pmAgent?.name ?? null, byRun: new Map(runRows.map(r => [r.id, { name: r.name, role: r.role }])) }
}

function nameIn({ pm, byRun }: Naming, actor: Actor): string | null {
  if (actor.kind === 'human') return actor.viaPm ? pm : null
  if (actor.kind === 'agent') return actor.role === 'pm' ? pm : byRun.get(actor.runId)?.name ?? null
  return null
}

// Audit actors keep only the role and run. The PM is found by its role, as
// the project overview does, and other agents by their run's agent; an action
// the human confirmed through the PM is the PM's. Null when the agent can't be
// found, and the caller shows the role label.
export async function actorNames(db: Executor, actors: Actor[]): Promise<(actor: Actor) => string | null> {
  const naming = await loadNaming(db, actors, actorRunIds(actors))
  return actor => nameIn(naming, actor)
}

// Who each entry is shown under, and that agent's name. An entry the server
// recorded for an agent's work is the agent's (causingRunId); when that run
// is gone it stays the server's.
export async function shownActors(db: Executor, rows: AuditRow[]): Promise<(row: AuditRow) => { actor: Actor, agentName: string | null }> {
  const actors = rows.map(r => r.actor)
  const naming = await loadNaming(db, actors, [...actorRunIds(actors), ...rows.flatMap(r => causingRunId(r) ?? [])])
  return (row) => {
    const runId = causingRunId(row)
    const agent = runId ? naming.byRun.get(runId) : undefined
    const actor: Actor = agent && runId ? { kind: 'agent', role: agent.role, runId } : row.actor
    return { actor, agentName: nameIn(naming, actor) }
  }
}
