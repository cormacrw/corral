import { ACTIVE_RUN_STATES, clip, isAgentPaused, taskRef } from '@corral/core'
import { schema, type Executor } from '@corral/db'
import { and, desc, eq, inArray, lte, notInArray, sql, type SQL } from 'drizzle-orm'
import { listAgents } from './runs.ts'

const { deliveries, projects, runs, tasks } = schema

// The tool's answer has to fit in one tool response, so runs are capped per
// agent and long text is cut. Asking for one agent gets more of both.
const ACTIVE_RUN_LIMIT = 10
const RECENT_RUNS = { team: 3, agent: 20 }
const TEXT_LIMIT = { team: 200, agent: 500 }

export class UnknownAgent extends Error {}

// Loads up to `limit` runs per agent in one windowed query instead of 2N queries
async function agentRunsByAgent(db: Executor, agentIds: string[], where: SQL | undefined, order: SQL[], limit: number, textLimit: number) {
  if (agentIds.length === 0) return new Map<string, ReturnType<typeof formatRun>[]>()
  const ranked = db.select({
    id: runs.id,
    rn: sql<number>`row_number() over (partition by ${runs.agentId} order by ${sql.join(order, sql`, `)})`.as('rn')
  }).from(runs)
    .where(and(inArray(runs.agentId, agentIds), where))
    .as('ranked')
  const rows = await db.select({
    run: runs,
    projectName: projects.name,
    prefix: projects.prefix,
    taskNumber: tasks.number,
    taskTitle: tasks.title,
    deliveryTitle: deliveries.title
  }).from(ranked)
    .innerJoin(runs, eq(runs.id, ranked.id))
    .leftJoin(projects, eq(projects.id, runs.projectId))
    .leftJoin(tasks, eq(tasks.id, runs.taskId))
    .leftJoin(deliveries, eq(deliveries.id, runs.parentId))
    .where(lte(ranked.rn, limit))
    .orderBy(...order)
  const byAgent = new Map<string, ReturnType<typeof formatRun>[]>()
  for (const row of rows) {
    const list = byAgent.get(row.run.agentId) ?? []
    list.push(formatRun(row, textLimit))
    byAgent.set(row.run.agentId, list)
  }
  return byAgent
}

function formatRun({ run, projectName, prefix, taskNumber, taskTitle, deliveryTitle }: {
  run: typeof runs.$inferSelect
  projectName: string | null
  prefix: string | null
  taskNumber: number | null
  taskTitle: string | null
  deliveryTitle: string | null
}, textLimit: number) {
  return {
    number: run.number,
    state: run.state,
    outcome: run.outcome,
    project: projectName ?? 'Global',
    task: taskNumber === null || prefix === null ? null : { ref: taskRef(prefix, taskNumber), title: taskTitle },
    delivery: run.parentId === null ? null : { id: run.parentId, title: deliveryTitle },
    role: run.role,
    runner: run.runnerName,
    summary: run.summary && clip(run.summary, textLimit),
    error: run.error && clip(run.error, textLimit),
    rateLimitResetAt: run.rateLimitResetAt?.toISOString() ?? null,
    queuedAt: run.queuedAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    endedAt: run.endedAt?.toISOString() ?? null
  }
}

// What the agents are doing, across every project: agents aren't tied to one,
// so an agent busy elsewhere would otherwise look idle. A name picks one agent
// and returns more of its history.
export async function agentActivity(db: Executor, name?: string) {
  const all = await listAgents(db)
  const named = name === undefined ? undefined : all.find(a => a.name === name) ?? all.find(a => a.name.toLowerCase() === name.toLowerCase())
  if (name !== undefined && !named) throw new UnknownAgent(`There is no agent "${name}". The agents are: ${all.map(a => a.name).join(', ')}.`)
  const scope = named ? 'agent' : 'team'
  const selected = named ? [named] : all
  const agentIds = selected.map(a => a.id)
  const now = new Date()
  const [activeByAgent, recentByAgent] = await Promise.all([
    // Runs already working come first, so a long queue can't hide them
    agentRunsByAgent(db, agentIds, inArray(runs.state, [...ACTIVE_RUN_STATES]), [sql`${runs.startedAt} desc nulls last`, desc(runs.number)], ACTIVE_RUN_LIMIT, TEXT_LIMIT[scope]),
    agentRunsByAgent(db, agentIds, notInArray(runs.state, [...ACTIVE_RUN_STATES]), [desc(runs.number)], RECENT_RUNS[scope], TEXT_LIMIT[scope])
  ])
  return {
    agents: selected.map((agent) => {
      const paused = isAgentPaused(agent, now)
      return {
        name: agent.name,
        role: agent.role,
        runtime: agent.runtime,
        status: agent.activeRuns > 0 ? 'busy' : paused ? 'paused' : 'idle',
        paused: agent.paused,
        pausedUntil: agent.pausedUntil,
        // Can exceed activeRuns.length, which is capped
        activeRunCount: agent.activeRuns,
        activeRuns: activeByAgent.get(agent.id) ?? [],
        recentRuns: recentByAgent.get(agent.id) ?? []
      }
    })
  }
}
