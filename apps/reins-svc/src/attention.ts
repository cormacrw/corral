import type { PlanThreadAttention, PlanThreadItem } from '@corral/contracts'
import { schema, type Executor } from '@corral/db'
import { and, count, eq, inArray, isNull, ne } from 'drizzle-orm'
import { ensureAgent } from './agent.ts'
import { conversationStates, type ConversationAttention } from './state.ts'

const { conversations, planDeliveries, planTasks, projects } = schema

// Only open conversations waiting on a human decision belong in the Inbox: a
// question, a plan needing approval or a turn that failed with nothing left
// to retry it. Unread replies are conversation (D11) and stay in Reins. The
// web merges these into Factory's Inbox, newest first by `at`.
export async function attention(db: Executor): Promise<PlanThreadItem[]> {
  const rows = await db.select({ conversation: conversations, project: projects }).from(conversations)
    .leftJoin(projects, eq(projects.id, conversations.projectId))
    .where(isNull(conversations.closedAt))
  const states = await conversationStates(db, rows.map(r => r.conversation))
  const waiting = rows.flatMap(({ project }, i) => {
    const { session, attention } = states[i]!
    return attention.status === 'none' ? [] : [{ session, attention, project }]
  })
  if (waiting.length === 0) return []
  const planIds = waiting.flatMap(w => w.attention.status === 'needs_approval' ? [w.attention.plan.id] : [])
  // Factory's plan items, read from the same database (D35)
  const [agent, deliveryCounts, taskCounts] = await Promise.all([
    ensureAgent(db),
    planIds.length > 0
      ? db.select({ planId: planDeliveries.planId, count: count(planDeliveries.parentId) }).from(planDeliveries).where(inArray(planDeliveries.planId, planIds)).groupBy(planDeliveries.planId)
      : [],
    // Tasks dropped in a revision keep a 'removed' row and aren't part of the plan
    planIds.length > 0
      ? db.select({ planId: planTasks.planId, count: count() }).from(planTasks).where(and(inArray(planTasks.planId, planIds), ne(planTasks.change, 'removed'))).groupBy(planTasks.planId)
      : []
  ])
  const sender = { name: agent.name, role: 'pm' as const }
  const deliveriesOf = new Map(deliveryCounts.map(e => [e.planId, e.count]))
  const tasksOf = new Map(taskCounts.map(t => [t.planId, t.count]))
  return waiting.map(({ session, attention, project }) => {
    const { since, ...state } = threadAttention(attention as Exclude<ConversationAttention, { status: 'none' }>, deliveriesOf, tasksOf)
    return {
      ...state,
      id: session.id,
      type: 'plan_thread' as const,
      project: project ? { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: thumbnailUrl(project) } : null,
      sessionId: session.id,
      runtime: session.runtime,
      subject: session.title,
      preview: session.preview,
      sender,
      at: since.toISOString(),
      unread: session.unread,
      activeRunId: session.activeRunId,
      taskId: null,
      taskRef: null,
      prUrl: null,
      resolution: null
    }
  }).sort((a, b) => b.at.localeCompare(a.at))
}

// Factory serves a project's thumbnail; its URL changes with the picture
function thumbnailUrl(project: { slug: string, thumbnailBlob: string | null }): string | null {
  return project.thumbnailBlob ? `/api/projects/${encodeURIComponent(project.slug)}/thumbnail?v=${project.thumbnailBlob.slice(0, 12)}` : null
}

// What a conversation waits on, with the data its status needs
function threadAttention(attention: Exclude<ConversationAttention, { status: 'none' }>, deliveriesOf: Map<string, number>, tasksOf: Map<string, number>): PlanThreadAttention & { since: Date } {
  switch (attention.status) {
    case 'question': {
      const { text, recommendation, options, createdAt } = attention.question
      return { status: 'question', question: { text, recommendation, options }, plan: null, planId: null, failure: null, since: createdAt }
    }
    case 'needs_approval': {
      const { plan } = attention
      // Plans saved before plan_deliveries existed have no delivery rows, only
      // plans.parentId, so count that as one delivery.
      const summary = { id: plan.id, version: plan.version, title: plan.title, summary: plan.summary, deliveryCount: deliveriesOf.get(plan.id) ?? (plan.parentId ? 1 : 0), taskCount: tasksOf.get(plan.id) ?? 0 }
      return { status: 'needs_approval', question: null, plan: summary, planId: plan.id, failure: null, since: plan.createdAt }
    }
    case 'failed':
      return { status: 'failed', question: null, plan: null, planId: null, failure: attention.failure.text, since: attention.failure.createdAt }
  }
}
