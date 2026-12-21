import { runLifecycleSchema, type Agent, type CreateAgentInput, type Evidence, type PatchAgentInput, type Review, type Run, type RunEvent } from '@corral/contracts'
import { ACTIVE_RUN_STATES, AGENT_ROLES, taskRef, type Actor, type AgentRole, type RunState } from '@corral/core'
import { schema, type Executor } from '@corral/db'
import { and, count, desc, eq, gte, inArray, ne, or, sql, type SQL } from 'drizzle-orm'
import { appendAudit, auditEvent, auditText } from './audit.ts'
import { ApiFailure, notFound } from './errors.ts'
import { avatarUrl } from './avatars.ts'
import type { BlobHandle, BlobStore } from './blob-store.ts'
import type { Transcripts } from './transcripts.ts'

const { agents, deliveries, evidence, projects, reviews, runs, tasks } = schema

const runColumns = {
  run: runs,
  agentName: agents.name,
  agentRuntime: agents.runtime,
  prefix: projects.prefix,
  taskNumber: tasks.number,
  taskTitle: tasks.title,
  deliveryTitle: deliveries.title
}

type RunJoin = {
  run: typeof runs.$inferSelect
  agentName: string
  agentRuntime: string
  prefix: string | null
  taskNumber: number | null
  taskTitle: string | null
  deliveryTitle: string | null
}

function toRun({ run, agentName, agentRuntime, prefix, taskNumber, taskTitle, deliveryTitle }: RunJoin): Run {
  return {
    id: run.id,
    runnerId: run.runnerId,
    runnerName: run.runnerName,
    number: run.number,
    agentId: run.agentId,
    agentName,
    agentRuntime,
    projectId: run.projectId,
    planSessionId: run.planSessionId,
    taskId: run.taskId,
    taskRef: taskNumber === null ? null : taskRef(prefix!, taskNumber),
    taskTitle,
    parentId: run.parentId,
    deliveryTitle,
    summary: run.summary,
    review: run.review,
    conflictedFiles: run.conflictedFiles,
    error: run.error,
    headSha: run.headSha,
    inputTokens: run.inputTokens,
    cacheWriteTokens: run.cacheWriteTokens,
    cacheReadTokens: run.cacheReadTokens,
    sessionStart: run.sessionStart,
    outputTokens: run.outputTokens,
    rateLimitResetAt: run.rateLimitResetAt?.toISOString() ?? null,
    queuedAt: run.queuedAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    timings: run.timings,
    // The checks on the runs table allow only what this accepts
    ...runLifecycleSchema.parse({ role: run.role, state: run.state, outcome: run.outcome, endedAt: run.endedAt?.toISOString() ?? null })
  }
}

// A history window (`since`) returns every run queued since then, up to this
// many, so a dashboard's chart isn't cut at the default page of 50
const RUN_HISTORY_LIMIT = 2000

export async function listRuns(db: Executor, filter: { runnerId?: string, agentId?: string, taskId?: string, projectId?: string, role?: AgentRole, state?: RunState, active?: boolean, since?: Date }, limit?: number): Promise<Run[]> {
  const where: SQL[] = []
  if (filter.runnerId) where.push(eq(runs.runnerId, filter.runnerId))
  if (filter.agentId) where.push(eq(runs.agentId, filter.agentId))
  if (filter.taskId) where.push(eq(runs.taskId, filter.taskId))
  if (filter.projectId) where.push(eq(runs.projectId, filter.projectId))
  if (filter.role) where.push(eq(runs.role, filter.role))
  if (filter.state) where.push(eq(runs.state, filter.state))
  if (filter.active) where.push(inArray(runs.state, [...ACTIVE_RUN_STATES]))
  if (filter.since) where.push(gte(runs.queuedAt, filter.since))
  const query = db.select(runColumns).from(runs)
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .leftJoin(projects, eq(projects.id, runs.projectId))
    .leftJoin(tasks, eq(tasks.id, runs.taskId))
    .leftJoin(deliveries, eq(deliveries.id, runs.parentId))
    .where(and(...where))
    .orderBy(desc(runs.number))
  // Active runs are a live snapshot, not a page of history: truncating it
  // would hide delivery workers behind runs from other projects. Explicit tool
  // limits still apply, and history keeps its default page size.
  const rows = await (limit === undefined && filter.active ? query : query.limit(limit ?? (filter.since ? RUN_HISTORY_LIMIT : 50)))
  return rows.map(toRun)
}

export async function findRun(db: Executor, where: SQL): Promise<Run | null> {
  const [row] = await db.select(runColumns).from(runs)
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .leftJoin(projects, eq(projects.id, runs.projectId))
    .leftJoin(tasks, eq(tasks.id, runs.taskId))
    .leftJoin(deliveries, eq(deliveries.id, runs.parentId))
    .where(where)
  return row ? toRun(row) : null
}

export async function getRun(db: Executor, runId: string): Promise<Run> {
  const run = await findRun(db, eq(runs.id, runId))
  if (!run) throw notFound()
  return run
}

// From its blob once the run has ended, from its spool while it's live
export async function readRunTranscript(db: Executor, transcripts: Pick<Transcripts, 'read'>, runId: string): Promise<RunEvent[]> {
  const [row] = await db.select({ blob: runs.transcriptBlob }).from(runs).where(eq(runs.id, runId))
  if (!row) throw notFound()
  return transcripts.read(runId, row.blob)
}

export async function listAgents(db: Executor): Promise<Agent[]> {
  // PM, developer, designer, reviewer, librarian, then by age: the default agents share one
  // creation time, so that alone would let them shuffle
  const rows = (await db.select().from(agents).orderBy(agents.createdAt, agents.name)).sort((a, b) => AGENT_ROLES.indexOf(a.role) - AGENT_ROLES.indexOf(b.role))
  const active = await db.select({ agentId: runs.agentId, n: count() }).from(runs)
    .where(inArray(runs.state, [...ACTIVE_RUN_STATES]))
    .groupBy(runs.agentId)
  // Juno is Reins' agent now (D36): the PM's entry shows Reins' settings and
  // live turns, read from the same database; Factory's row keeps its history
  const [juno] = await db.select().from(schema.reinsAgent).orderBy(schema.reinsAgent.createdAt).limit(1)
  const [turns] = juno ? await db.select({ n: count() }).from(schema.turns).where(ne(schema.turns.state, 'ended')) : []
  return rows.map(a => a.role === 'pm' && juno ? { ...a, name: juno.name, runtime: juno.runtime, model: juno.model, paused: juno.paused, pausedUntil: juno.pausedUntil, live: turns?.n ?? 0 } : { ...a, live: null }).map(a => ({
    id: a.id,
    name: a.name,
    role: a.role,
    runtime: a.runtime,
    model: a.model,
    concurrency: a.concurrency,
    paused: a.paused,
    wakeIntervalSeconds: a.wakeIntervalSeconds,
    pausedUntil: a.pausedUntil?.toISOString() ?? null,
    activeRuns: a.live ?? active.find(x => x.agentId === a.id)?.n ?? 0,
    avatarUrl: avatarUrl(`agents/${a.id}`, a.avatarBlob)
  }))
}

function toEvidence(row: typeof evidence.$inferSelect): Evidence {
  return {
    id: row.id,
    taskId: row.taskId,
    criterionId: row.criterionId,
    runId: row.runId,
    round: row.round,
    ...(row.kind === 'note'
      ? { kind: row.kind, note: row.note, fileName: null, contentType: null, size: 0 as const, url: null }
      : { kind: row.kind, note: row.note, fileName: row.fileName!, contentType: row.contentType!, size: row.size, url: `/api/evidence/${row.id}/file` }),
    createdAt: row.createdAt.toISOString()
  }
}

// A new developer or reviewer (design/settings.md). The scheduler treats it
// like the defaults: any free agent of the role claims the next task.
export async function createAgent(db: Executor, input: CreateAgentInput, actor: Actor): Promise<Agent> {
  const row = await db.transaction(async (tx) => {
    const [created] = await tx.insert(agents).values(input).returning()
    await appendAudit(tx, { actor }, auditEvent('agent.created', { agentId: created!.id, role: created!.role, runtime: created!.runtime }))
    return created!
  })
  return (await listAgents(db)).find(a => a.id === row.id)!
}

// Agent pause, concurrency, wake interval and runtime (PRD §7.11 control panel, design/settings.md)
export async function patchAgent(db: Executor, agentId: string, input: PatchAgentInput, actor: Actor): Promise<Agent> {
  await db.transaction(async (tx) => {
    // Locked like claimNextTask does, so no run starts while the runtime changes
    const [current] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')
    if (!current) throw notFound()
    // Reins and Library schedule their own turns (D13, D38).
    if (current.role === 'pm' || current.role === 'librarian') {
      if (input.concurrency !== undefined || input.wakeIntervalSeconds !== undefined) throw new ApiFailure(400, { code: 'concurrency_not_applicable' })
      if (input.role !== undefined) throw new ApiFailure(409, { code: 'conflict', constraint: `single_${current.role}` })
    }
    // A model belongs to one CLI. A provider-only edit resets the picker.
    if (current.role === 'librarian' && input.runtime !== undefined && input.runtime !== current.runtime && input.model === undefined) {
      input = { ...input, model: null }
    }
    if ((input.runtime !== undefined && input.runtime !== current.runtime)
      || (input.role !== undefined && input.role !== current.role)
      || (input.model !== undefined && input.model !== current.model)) {
      // A queued or running run was started with the old settings
      const [active] = await tx.select({ n: count() }).from(runs)
        .where(and(eq(runs.agentId, agentId), inArray(runs.state, [...ACTIVE_RUN_STATES])))
      if (active!.n > 0) throw new ApiFailure(409, { code: 'conflict', constraint: 'agent_has_active_runs' })
    }
    // Resuming also ends a usage-limit wait, so the human can overrule it (D3)
    await tx.update(agents).set({ ...input, ...(input.paused === false && { pausedUntil: null }), updatedAt: new Date() }).where(eq(agents.id, agentId))
    // The agents page's PM is Juno, whose settings are Reins' (D36)
    if (current.role === 'pm') {
      const { name, runtime, model, paused } = input
      await tx.update(schema.reinsAgent).set({ ...(name !== undefined && { name }), ...(runtime !== undefined && { runtime }), ...(model !== undefined && { model }), ...(paused !== undefined && { paused, ...(!paused && { pausedUntil: null }) }), updatedAt: new Date() })
    }
    const detail = { agentId, changed: Object.keys(input) }
    const event = input.paused === undefined
      ? auditEvent('agent.updated', detail)
      : input.paused ? auditEvent('agent.paused', detail) : auditEvent('agent.resumed', detail)
    await appendAudit(tx, { actor }, event)
  })
  return (await listAgents(db)).find(a => a.id === agentId)!
}

export function toReview(row: typeof reviews.$inferSelect): Review {
  return {
    id: row.id,
    taskId: row.taskId,
    runId: row.runId,
    round: row.round,
    headSha: row.headSha,
    verdict: row.verdict,
    summary: row.summary,
    criteria: row.criteria,
    author: row.author,
    createdAt: row.createdAt.toISOString()
  }
}

export async function listReviews(db: Executor, taskId: string): Promise<Review[]> {
  const rows = await db.select().from(reviews).where(eq(reviews.taskId, taskId)).orderBy(desc(reviews.createdAt))
  return rows.map(toReview)
}

// An evidence item's file; none for a note
export async function readEvidenceFile(db: Executor, blobs: BlobStore, evidenceId: string): Promise<{ file: BlobHandle, contentType: string | null, fileName: string | null } | null> {
  const [row] = await db.select().from(evidence).where(eq(evidence.id, evidenceId))
  const file = row?.blob ? await blobs.open(row.blob) : null
  return row && file ? { file, contentType: row.contentType, fileName: row.fileName } : null
}

// Only the human-facing endpoint needs the request boundary. A later resolve
// resets rounds and moves Inbox since, but doesn't supersede this request.
export async function taskEvidence(db: Executor, taskId: string): Promise<Evidence[]> {
  const { auditLog } = schema
  const items = await listEvidence(db, taskId)
  if (!items.length) return items
  const [request] = await db.select({ at: auditLog.createdAt }).from(auditLog)
    .innerJoin(tasks, eq(tasks.id, taskId))
    .where(or(
      and(eq(auditLog.taskId, taskId), eq(auditLog.action, 'task.transition'),
        sql`${auditLog.actor}->>'kind' = 'human'`,
        sql`coalesce(${auditLog.detail}->'event'->>'type', ${auditText('task.transition', 'event')}) = 'human_request_changes'`),
      and(eq(auditLog.action, 'delivery.pr'), sql`${auditText('delivery.pr', 'parentId')} = ${tasks.parentId}::text`,
        sql`${auditText('delivery.pr', 'event')} = 'human_changes_requested'`)
    )).orderBy(desc(auditLog.createdAt)).limit(1)
  return request ? items.map(item => ({ ...item, changesRequestedAt: request.at.toISOString() })) : items
}

export async function listEvidence(db: Executor, taskId: string): Promise<Evidence[]> {
  const rows = await db.select().from(evidence).where(eq(evidence.taskId, taskId)).orderBy(desc(evidence.createdAt))
  return rows.map(toEvidence)
}

// Each task's evidence, newest first
export async function listEvidenceFor(db: Executor, taskIds: string[]): Promise<Map<string, Evidence[]>> {
  if (taskIds.length === 0) return new Map()
  const rows = await db.select().from(evidence).where(inArray(evidence.taskId, taskIds)).orderBy(desc(evidence.createdAt))
  return Map.groupBy(rows.map(toEvidence), e => e.taskId!)
}
