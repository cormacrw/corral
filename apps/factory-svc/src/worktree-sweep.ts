import { SERVER_ACTOR } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, gte, isNotNull, isNull, ne } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import type { RunnerHub } from './runner-hub.ts'

const { conversations, deliveries, tasks } = schema

// How long a Plan session keeps its pm worktree after its last activity. The
// next PM turn recreates it at the same path, so the agent session still resumes.
export const PM_WORKTREE_TTL = 24 * 60 * 60 * 1000

const SWEEP_INTERVAL_MS = 60 * 60 * 1000

interface WorktreeSweepDeps {
  db: Database
  runner: RunnerHub
  now: () => Date
}

// Removes the worktrees nothing needs any more, on every online runner, each
// time a runner connects and then hourly. It also retries a cleanup_worktrees
// that failed because no runner was online. Merges and deletions already
// comment on kept worktrees, so this only writes to the audit log.
export class WorktreeSweep {
  #d: WorktreeSweepDeps
  #timer: NodeJS.Timeout | null = null
  #running: Promise<void> | null = null
  #again = false

  constructor(deps: WorktreeSweepDeps) {
    this.#d = deps
  }

  start(intervalMs = SWEEP_INTERVAL_MS): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = setInterval(() => void this.run(), intervalMs)
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  // Sweeps never overlap. One asked for during a sweep runs after it, so a
  // runner connecting meanwhile still gets one.
  async run(): Promise<void> {
    if (this.#running) {
      this.#again = true
      return this.#running
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false
          await this.#sweep().catch(error => console.error('Worktree sweep failed', error))
        } while (this.#again)
      } finally {
        this.#running = null
      }
    })()
    return this.#running
  }

  async #sweep(): Promise<void> {
    const { db, runner } = this.#d
    if (!runner.online) return
    const results = await runner.sweepWorktrees({ kind: 'sweep_worktrees', ...await this.#keepSet() })
    const answers = results.flatMap(r => r.status === 'fulfilled' ? [r.value] : [])
    for (const result of results) {
      if (result.status === 'rejected') console.error('Worktree sweep failed on a runner', result.reason)
    }
    if (!answers.length) return
    await appendAudit(db, { actor: SERVER_ACTOR }, auditEvent('worktrees.swept', { removed: answers.flatMap(a => a.removed), kept: answers.flatMap(a => a.kept) }))
  }

  async #keepSet(): Promise<{ keepTaskIds: string[], keepPlanSessionIds: string[], keepParentIds: string[] }> {
    const { db } = this.#d
    const cutoff = new Date(this.#d.now().getTime() - PM_WORKTREE_TTL)
    // Soft-deleted tasks stay in the table, but nothing runs on them again
    const keptTasks = await db.select({ id: tasks.id }).from(tasks)
      .where(and(ne(tasks.status, 'merged'), isNull(tasks.deletedAt)))
    // Checkouts of Factory's PM turns from before Reins ran them (D36) go
    // once their conversation is idle; Reins' own live elsewhere on the runner
    const keptSessions = await db.select({ id: conversations.id }).from(conversations).where(gte(conversations.updatedAt, cutoff))
    const keptDeliveries = await db.select({ id: deliveries.id }).from(deliveries).where(and(isNull(deliveries.mergeCommitSha), isNotNull(deliveries.reviewMode)))
    return { keepTaskIds: keptTasks.map(t => t.id), keepPlanSessionIds: keptSessions.map(s => s.id), keepParentIds: keptDeliveries.map(e => e.id) }
  }
}
