import { ACTIVE_RUN_STATES, RUNNABLE_STATUSES, isAgentPaused, isAuthoringRole, leaseExpiry, transition, type Actor, type TaskStatus } from '@corral/core'
import { schema, type AgentRow, type Executor, type TaskRow } from '@corral/db'
import { and, asc, count, eq, inArray, isNotNull, isNull, ne, notInArray, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { holdsAcrossDeliveriesSql, holdsDeliveryOpenSql, parentHolds, unfinishedTask } from './delivery-sql.ts'
import { appendAudit, auditEvent } from './audit.ts'
import { verdictForSubmission } from './task-submissions.ts'
import { toTaskState } from './task-rows.ts'

const { agents, projects, reviews, runs, deliveries, deliveryDependencies, taskDependencies, tasks } = schema

// How many candidate tasks a placing claim locks and tries at a time
export const PLACE_BATCH = 50

const scheduler: Actor = { kind: 'system', component: 'scheduler' }

export interface Claim {
  taskId: string
  runId: string
  runNumber: number
  // The fencing token every write from this run must carry
  leaseEpoch: number
  leaseExpiresAt: Date
  status: TaskStatus
  // Where the run goes; null only when the caller placed nothing
  runnerId: string | null
}

// `place` picks the runner for a candidate task, or null when none can take
// it now: that task is skipped without a lease and the next one is tried.
export type Place = (tx: Executor, task: TaskRow) => Promise<string | null>
export type BatchPlace = (tx: Executor, candidates: TaskRow[], agent: AgentRow) => Promise<{ task: TaskRow, runnerId: string } | null>

export async function hasCapacity(tx: Executor, agent: AgentRow, now: Date): Promise<boolean> {
  if (isAgentPaused(agent, now)) return false
  const [active] = await tx.select({ n: count() }).from(runs).where(and(eq(runs.agentId, agent.id), inArray(runs.state, [...ACTIVE_RUN_STATES])))
  return active!.n < agent.concurrency
}

// Atomically gives an agent the next task to work on, or null if there's
// nothing eligible or the agent is at capacity (flows.md step 2).
//
// Developer and designer runs pick up their own task types in Ready
// (→ In progress) and In progress with no lease, e.g. after changes were requested (D10). Priority wins first,
// then In progress before Ready, then oldest createdAt and id. Reviewer runs pick
// up Agent review tasks with no verdict since their latest submission (flows.md
// step 6). Two claims can't take the same task: the candidate row is locked
// with SKIP LOCKED, so a parallel claim moves on to the next task instead of
// waiting for this one. Locking the agent row first means its concurrency
// limit can't be overshot either. This is only meaningful on Postgres; PGlite
// runs one transaction at a time (D14).
//
// `only` limits the claim to those tasks, for an agent still inside its
// wake interval that an event about them may start anyway. `skip` leaves
// those tasks out, e.g. ones whose run couldn't start earlier in the pass.
// A task an agent could claim now, before its role and dependencies are
// checked. The query must join the task's project.
export const claimable = () => and(
  inArray(tasks.status, [...RUNNABLE_STATUSES]),
  isNull(tasks.leaseRunId),
  isNull(tasks.retryStop),
  isNull(tasks.deletedAt),
  eq(tasks.paused, false),
  eq(projects.paused, false)
)

export async function claimNextTask(db: Executor, agentId: string, now = new Date(), only?: readonly string[], skip: readonly string[] = [], place?: Place | { batch: BatchPlace }): Promise<Claim | null> {
  if (only?.length === 0) return null
  return db.transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')
    if (!agent) throw new Error(`Unknown agent ${agentId}`)
    if (agent.role === 'pm') throw new Error('PM turns are not claimed; they run when the human sends a message (D9)')
    if (!await hasCapacity(tx, agent, now)) return null

    const dependency = alias(tasks, 'dependency')
    const dependencyDelivery = alias(deliveries, 'dependency_delivery')
    const deliveryTask = alias(tasks, 'delivery_task')
    const author = isAuthoringRole(agent.role)
    const eligible = author
      ? and(
          inArray(tasks.status, ['ready', 'in_progress']),
          agent.role === 'designer' ? eq(tasks.type, 'design') : ne(tasks.type, 'design'),
          // Every dependency finished for its type (D19/D20). Work in another
          // delivery is only on the target branch once that delivery is done (D27)
          notExists(tx.select({ one: sql`1` }).from(taskDependencies)
            .innerJoin(dependency, eq(dependency.id, taskDependencies.dependsOnId))
            .leftJoin(dependencyDelivery, eq(dependencyDelivery.id, dependency.parentId))
            .where(and(eq(taskDependencies.taskId, tasks.id), or(
              unfinishedTask(dependency),
              parentHolds(tx, dependency),
              holdsAcrossDeliveriesSql(dependency, dependencyDelivery, tasks.parentId)
            )))),
          notExists(tx.select({ one: sql`1` }).from(deliveryDependencies)
            .innerJoin(deliveries, eq(deliveries.id, deliveryDependencies.dependsOnParentId))
            .innerJoin(deliveryTask, eq(deliveryTask.parentId, deliveries.id))
            .where(and(eq(deliveryDependencies.parentId, tasks.parentId), holdsDeliveryOpenSql(deliveryTask, deliveries))))
        )
      : and(
          eq(tasks.status, 'agent_review'),
          isNotNull(tasks.headSha),
          notExists(tx.select({ one: sql`1` }).from(reviews).where(verdictForSubmission(tx)))
        )
    const batch = (offset: number) => tx.select({ task: tasks })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(
        claimable(),
        eligible,
        only && inArray(tasks.id, [...only]),
        skip.length > 0 ? notInArray(tasks.id, [...skip]) : undefined
      ))
      // Priority enum: urgent first. The explicit status rank avoids enum order;
      // createdAt and id keep each status group stable across placement pages.
      .orderBy(asc(tasks.priority), ...(author
        ? [asc(sql`case when ${tasks.status} = 'in_progress' then 0 else 1 end`)]
        : []), asc(tasks.createdAt), asc(tasks.id))
      .limit(place ? PLACE_BATCH : 1)
      .offset(offset)
      .for('update', { of: tasks, skipLocked: true })
    let task: TaskRow | null = null
    let runnerId: string | null = null
    // Without placement the first candidate wins. With it, tasks no runner
    // can take now are skipped, and the scan carries on past them batch by
    // batch so that a long line of waiting tasks can't hide placeable work.
    // Rows this transaction already locked stay visible to it, so the offset
    // walks the same ordering.
    for (let offset = 0; !task; offset += PLACE_BATCH) {
      const candidates = await batch(offset)
      if (candidates.length === 0) break
      if (place && typeof place === 'object') {
        const picked = await place.batch(tx, candidates.map(c => c.task), agent)
        if (picked) {
          task = picked.task
          runnerId = picked.runnerId
        }
      } else {
        for (const candidate of candidates) {
          runnerId = place ? await place(tx, candidate.task) : null
          if (place && !runnerId) continue
          task = candidate.task
          break
        }
      }
      if (!place || candidates.length < PLACE_BATCH) break
    }
    if (!task) return null

    // Ready → In progress goes through core like every status change; an
    // In progress or Agent review task keeps its status and just gets a lease
    let status = task.status
    if (task.status === 'ready') {
      // The query only returns tasks whose dependencies are all finished
      const result = transition(toTaskState(task), { type: 'claim', dependencies: [] }, scheduler)
      if (!result.ok) throw new Error(`Claim rejected by core: ${result.error.code}`)
      status = result.task.status
    }

    const leaseEpoch = task.leaseEpoch + 1
    const leaseExpiresAt = leaseExpiry(now)
    const [run] = await tx.insert(runs).values({
      agentId,
      projectId: task.projectId,
      taskId: task.id,
      role: agent.role,
      runnerId,
      leaseEpoch,
      queuedAt: now
    }).returning()

    await tx.update(tasks).set({
      status,
      leaseEpoch,
      leaseRunId: run!.id,
      leaseRole: agent.role,
      leaseAcquiredAt: now,
      leaseHeartbeatAt: now,
      leaseExpiresAt,
      updatedAt: now
    }).where(eq(tasks.id, task.id))

    await appendAudit(tx, { projectId: task.projectId, taskId: task.id, actor: scheduler }, auditEvent('task.claimed', { runId: run!.id, agentId, leaseEpoch, from: task.status, to: status }))

    return { taskId: task.id, runId: run!.id, runNumber: run!.number, leaseEpoch, leaseExpiresAt, status, runnerId }
  })
}
