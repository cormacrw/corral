import type { Plan } from '@corral/contracts'
import type { Actor } from '@corral/core'
import { schema, type Database, type Executor } from '@corral/db'
import type { FactoryLink } from '@corral/contracts/app-links'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import type { EventBus } from './events.ts'
import { deleteDeliveryWithParent } from './parents.ts'
import { draftSessions } from './plan-items.ts'
import type { PlanProposals } from './plan-proposals.ts'
import { answerRecovery, askRecoveryQuestion } from './retry-recovery.ts'
import { loadTasks } from './task-views.ts'
import { deleteTaskRows } from './tasks.ts'

const { conversations, planDeliveries, planTasks, plans, tasks } = schema

const CLOSE_REFUSED = 'This thread has a proposed plan or owned Drafts. Ask the human to close it using Close thread and confirm the discard; agents cannot discard this work.'

interface Deps {
  db: Database
  events: EventBus
  proposals: Pick<PlanProposals, 'toPlans' | 'publishDrafts' | 'approve' | 'discard'>
  // Tasks a human's answer released, for the scheduler
  recoveryReady(taskIds: string[]): void
}

// What Reins asks of Factory about its conversations (D36): Factory keeps
// the proposals, Drafts and recovery stops. In this process when Reins is
// embedded; at /api/reins-link for standalone Reins (reins-link-routes.ts).
export class FactoryForReins implements FactoryLink {
  #d: Deps

  constructor(deps: Deps) {
    this.#d = deps
  }

  async plans(conversationId: string): Promise<Plan[]> {
    const rows = await this.#d.db.select().from(plans).where(eq(plans.sessionId, conversationId)).orderBy(plans.version)
    return this.#d.proposals.toPlans(rows)
  }

  async closable(conversationId: string, actor: Actor): Promise<{ ok: true } | { ok: false, error: string }> {
    return await this.#mayClose(this.#d.db, conversationId, actor) ? { ok: true } : { ok: false, error: CLOSE_REFUSED }
  }

  // Its Drafts go and a proposed plan is discarded, under the conversation's
  // lock, which proposing a plan takes too
  async closing(conversationId: string, actor: Actor): Promise<{ ok: true } | { ok: false, error: string }> {
    const { db, events } = this.#d
    const deleted = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(conversations).where(eq(conversations.id, conversationId)).for('update')
      if (!locked || locked.closedAt) return { owned: [], detached: [], discarded: [] as (typeof plans.$inferSelect)[] }
      if (!await this.#mayClose(tx, conversationId, actor)) return null
      const drafts = await tx.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks)
        .where(and(eq(tasks.status, 'draft'), isNull(tasks.deletedAt), inArray(tasks.id, tx.select({ id: planTasks.taskId }).from(planTasks)
          .innerJoin(plans, eq(plans.id, planTasks.planId)).where(eq(plans.sessionId, conversationId))))).for('update')
      const owners = await draftSessions(tx, drafts.map(t => t.id))
      const owned = drafts.filter(t => owners.get(t.id)?.id === conversationId)
      const detached = new Set<string>()
      for (const task of owned) {
        for (const id of await deleteTaskRows(tx, task.id, actor, 'Discarded with the Plan thread', { discardDraft: true })) detached.add(id)
      }
      const discarded = await tx.update(plans).set({ status: 'discarded' })
        .where(and(eq(plans.sessionId, conversationId), eq(plans.status, 'proposed'), isNull(plans.approvedAt)))
        .returning()
      if (discarded.length > 0) {
        const planParentRows = await tx.select({ parentId: planDeliveries.parentId }).from(planDeliveries)
          .where(inArray(planDeliveries.planId, discarded.map(p => p.id)))
        const parentIds = new Set<string>([
          ...discarded.flatMap(p => p.parentId ? [p.parentId] : []),
          ...planParentRows.flatMap(e => e.parentId ? [e.parentId] : [])
        ])
        for (const parentId of parentIds) {
          const [left] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).limit(1)
          if (!left) await deleteDeliveryWithParent(tx, parentId)
        }
        for (const plan of discarded) {
          await appendAudit(tx, { projectId: plan.projectId, actor }, auditEvent('plan.discarded', { planId: plan.id, version: plan.version, deleted: owned.filter(t => t.projectId === plan.projectId).length }))
        }
      }
      return { owned, detached: [...detached].filter(id => !owned.some(t => t.id === id)), discarded }
    })
    if (!deleted) return { ok: false, error: CLOSE_REFUSED }
    for (const task of deleted.owned) events.publish({ type: 'task.deleted', taskId: task.id, projectId: task.projectId })
    for (const task of await loadTasks(db, deleted.detached)) events.publish({ type: 'task.updated', task })
    for (const plan of await this.#d.proposals.toPlans(deleted.discarded)) events.publish({ type: 'plan.updated', plan })
    for (const projectId of new Set(deleted.owned.map(t => t.projectId))) await this.#d.proposals.publishDrafts(projectId)
    return { ok: true }
  }

  approvePlan(planId: string, actor: Actor, to: 'ready' | 'backlog'): Promise<Plan> {
    return this.#d.proposals.approve(planId, actor, to)
  }

  discardPlan(planId: string, actor: Actor): Promise<Plan> {
    return this.#d.proposals.discard(planId, actor)
  }

  questionAsked(conversationId: string, questionId: string, retryOptions: string[]): Promise<void> {
    return askRecoveryQuestion(this.#d.db, conversationId, questionId, retryOptions)
  }

  async answered(conversationId: string, questionId: string | null, text: string, actor: Actor): Promise<void> {
    const released = await answerRecovery(this.#d.db, this.#d.events, conversationId, text, actor, questionId)
    if (released.length) this.#d.recoveryReady(released)
  }

  // An agent may stop an empty thread, but discarding human-owned work
  // requires the human's confirmed close flow (D11/D30)
  async #mayClose(db: Executor, conversationId: string, actor: Actor): Promise<boolean> {
    if (actor.kind === 'human') return true
    const [proposed] = await db.select({ id: plans.id }).from(plans)
      .where(and(eq(plans.sessionId, conversationId), eq(plans.status, 'proposed'))).limit(1)
    const drafts = await db.select({ id: tasks.id }).from(tasks)
      .where(and(eq(tasks.status, 'draft'), isNull(tasks.deletedAt), inArray(tasks.id, db.select({ id: planTasks.taskId }).from(planTasks)
        .innerJoin(plans, eq(plans.id, planTasks.planId)).where(eq(plans.sessionId, conversationId)))))
    const owners = await draftSessions(db, drafts.map(t => t.id))
    return !proposed && !drafts.some(t => owners.get(t.id)?.id === conversationId)
  }
}
