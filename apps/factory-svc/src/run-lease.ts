import { ACTIVE_RUN_STATES, leaseExpiry } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm'
import type { RunContext, RunKind } from './run-context.ts'
import { STOP } from './run-stops.ts'

const { runs, tasks } = schema

// Where a run's lease lives. A task run's is on its task, which it fences
// against every other run; delivery reviews, delivery fixes and PM turns hold theirs
// on the run. Taking one is part of each claim (core's leaseExpiry);
// ending the run releases it (run-lifecycle).
export const Lease = {
  async renew(db: Database, ctx: RunContext, now: Date): Promise<void> {
    const leaseExpiresAt = leaseExpiry(now)
    if (ctx.kind !== 'task') {
      await db.update(runs).set({ leaseExpiresAt })
        .where(and(eq(runs.id, ctx.run.id), inArray(runs.state, [...ACTIVE_RUN_STATES]), eq(runs.leaseEpoch, ctx.run.leaseEpoch!)))
      return
    }
    if (!ctx.task) return
    await db.update(tasks).set({ leaseHeartbeatAt: now, leaseExpiresAt })
      .where(and(eq(tasks.id, ctx.task.id), eq(tasks.leaseRunId, ctx.run.id), eq(tasks.leaseEpoch, ctx.run.leaseEpoch!)))
  },

  // Any run whose lease ran out, though the run still looks live
  lapsed(ctx: RunContext, now: Date): boolean {
    const expiresAt = ctx.kind === 'task' ? ctx.task?.leaseExpiresAt : ctx.run.leaseExpiresAt
    return expiresAt != null && expiresAt <= now
  },

  // Runs whose lease ran out: the runner stopped heartbeating
  async expired(db: Database, now: Date): Promise<string[]> {
    const onRuns = await db.select({ id: runs.id }).from(runs).where(and(
      inArray(runs.state, [...ACTIVE_RUN_STATES]),
      lt(runs.leaseExpiresAt, now)
    ))
    const onTasks = await db.select({ runId: tasks.leaseRunId }).from(tasks)
      .where(and(isNotNull(tasks.leaseRunId), lt(tasks.leaseExpiresAt, now)))
    return [...onRuns.map(r => r.id), ...onTasks.map(r => r.runId!)]
  },

  expiredStop(kind: RunKind): string {
    switch (kind) {
      case 'task': return STOP.leaseExpired
      case 'pm': return STOP.pmLeaseExpired
      case 'delivery_fix': return STOP.fixLeaseExpired
      case 'delivery_review': return STOP.reviewLeaseExpired
    }
  }
}
