import { normalizeProposedPlan, toolName, type DraftSession, type Plan, type ProposedPlanInput, type DesignVersion, type TaskDesignPin } from '@corral/contracts'
import { checkPlan, checkPlanDeliveryDependencies, requiresHumanReview, designPinKey, diffPlans, markdownToRichText, optionalMarkdownToRichText, parseTaskRef, revisionProblem, richTextToMarkdown, TASK_REF_PATTERN, taskRef, type Actor, isSessionPin, type DesignPin, type DesignPinTarget, type DesignTaskPin, type SessionDesignPin, type PlanDependencyContext, type PlanRef, type ProposedPlan, type ProposedTask } from '@corral/core'
import { schema, type Database, type Executor, type PlanRevision, type ProjectRow, type TaskRow } from '@corral/db'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { appendAudit, auditEvent } from './audit.ts'
import { recordSessionHead, setDesignPin, type PinRow } from './designs.ts'
import { listDeliveries, replaceDeliveryDependencies, reviewModeLocked, withInvalidatedDeliveries } from './deliveries.ts'
import type { InvalidatedDeliveries } from './delivery-review-state.ts'
import { ApiFailure, notFound, requireHuman, ToolError } from './errors.ts'
import type { EventBus } from './events.ts'
import { checkParentCycles, collapseUnstartedParent, createDelivery, deleteDeliveryWithParent, isParent, listedTaskId, promoteToParent, promotionRefusal, syncParentContent } from './parents.ts'
import { HUMAN_PLAN_KEY, draftSessions } from './plan-items.ts'
import type { DesignLink, ReinsLink } from '@corral/contracts/app-links'
import { lowersMode, matchCriteria, newTaskLowersReview, reviewModeName, taskGatesLowered } from './review-gates.ts'
import { createTask, deleteTaskRows, patchTask, transitionTask } from './tasks.ts'
import { taskByRef } from './task-rows.ts'
import { loadTasks } from './task-views.ts'
import { taskCriteria } from './criteria.ts'

// A Plan session's proposals (D9, D10): the PM's plan versions, their Drafts
// and the revisions they stage, and the human's approve or discard

const { acceptanceCriteria, conversations, designVersions, deliveryDependencies, deliveries, planDeliveries, planTasks, plans, projects, runs, taskDependencies, tasks, turns } = schema

// Plans saved before plan_deliveries have only plans.parentId, under this key
const ONLY_DELIVERY = 'main'

// An existing task a plan names by ref
interface RefTarget {
  id: string
  number: number
  status: string
}

type PlanRow = typeof plans.$inferSelect

// Commands describe new writes, independently of nullable historical reads.
export interface ApprovePlanCommand {
  approvedBy: Extract<Actor, { kind: 'human' }>
  approvedAt: Date
}

export type PlanTaskWrite = {
  planId: string
  key: string
  position: number
} & (
  | { change: 'added' | 'changed' | 'unchanged', taskId: string, revision: PlanRevision | null }
  | { change: 'removed', taskId: string | null, revision?: null }
)

async function recordApproval(tx: Executor, planId: string, command: ApprovePlanCommand) {
  await tx.update(plans).set({ status: 'approved', ...command }).where(eq(plans.id, planId))
}

async function insertPlanTasks(tx: Executor, items: PlanTaskWrite[]) {
  await tx.insert(planTasks).values(items)
}

interface PlanProposalsDeps {
  db: Database
  events: EventBus
  // Reins, whose conversation approving a plan closes (D36)
  reins: Pick<ReinsLink, 'planApproved' | 'planChanged'>
  wake(taskIds?: readonly string[]): void
  // Design (D41), whose session versions a task can pin
  design?: (() => DesignLink | null) | undefined
}

export class PlanProposals {
  #d: PlanProposalsDeps

  constructor(deps: PlanProposalsDeps) {
    this.#d = deps
  }

  // A project's Drafts grouped by the Plan session they belong to, newest
  // session first (D10)
  async listDrafts(projectId: string): Promise<DraftSession[]> {
    const { db } = this.#d
    const [project] = await db.select().from(projects).where(eq(projects.id, projectId))
    if (!project) throw notFound()
    const rows = await db.select().from(tasks)
      .where(and(eq(tasks.projectId, projectId), eq(tasks.status, 'draft'), isNull(tasks.deletedAt))).orderBy(asc(tasks.number))
    const owners = await draftSessions(db, rows.map(r => r.id))
    const sessionIds = [...new Set([...owners.values()].map(o => o.id))]
    if (sessionIds.length === 0) return []
    const sessionRows = await db.select().from(conversations).where(inArray(conversations.id, sessionIds)).orderBy(desc(conversations.updatedAt), desc(conversations.createdAt))
    // Newest version first, so the first row per session is its latest plan
    const planRows = await db.select({ sessionId: plans.sessionId, status: plans.status }).from(plans)
      .where(inArray(plans.sessionId, sessionIds)).orderBy(desc(plans.version))
    return sessionRows.map(session => ({
      sessionId: session.id,
      title: session.title,
      updatedAt: session.updatedAt.toISOString(),
      planStatus: planRows.find(p => p.sessionId === session.id)?.status ?? null,
      drafts: rows.filter(r => owners.get(r.id)?.id === session.id).map(r => ({
        taskId: r.id, ref: taskRef(project.prefix, r.number), title: r.title, type: r.type, priority: r.priority
      }))
    }))
  }

  async publishDrafts(projectId: string): Promise<void> {
    this.#d.events.publish({ type: 'plan.drafts', projectId, sessions: await this.listDrafts(projectId) })
  }

  // Validates with core and saves a plan version. Tasks are created as
  // Drafts, seen only in the plan (D10); a revision updates, adds or deletes
  // the ones still in Draft by key. A task with a `ref` revises an existing
  // Backlog or unclaimed Ready task instead: its edits are staged on the plan
  // and written only when the human approves.
  // `session` is the Reins conversation the plan is proposed in, which keys
  // its versions; `turnId` Juno's turn proposing it, when one is (D36). Reins
  // shows the plan with the message the result's `attachment` describes.
  async propose(session: { id: string, projectId: string | null }, project: ProjectRow, turnId: string | null, input: ProposedPlanInput, actor: Actor) {
    const { db } = this.#d
    if (session.projectId && project.id !== session.projectId) throw new ToolError(`The plan was not saved: this conversation belongs to another project, so it can't plan for ${project.slug}. Start a thread in ${project.slug} with ${toolName('start_thread')} and propose it there.`)
    const keepsReview = new Set(input.tasks.filter(t => t.humanReview === undefined).map(t => t.key))
    const proposed = normalizeProposedPlan(input)
    const { found, targets } = await this.#lookupRefs(project, proposed)
    // A new top-level task that leaves the flag out takes the project's
    // default, and can't turn it off: that lowers a gate, so it takes the
    // human's confirmation through update_task once the task exists. A new
    // sub-task gets its review from its parent's mode, so it starts off.
    const lowered: string[] = []
    for (const task of proposed.tasks) {
      if (task.ref || task.delivery) continue
      if (keepsReview.has(task.key)) task.humanReview = requiresHumanReview(task.type, project.humanReviewDefault)
      else if (newTaskLowersReview(project, task)) lowered.push(`"${task.title}"`)
    }
    if (lowered.length > 0) {
      throw new ToolError(`The plan was not saved: ${project.name} has human review on by default, so a new task can't set humanReview to false (${lowered.join(', ')}). Leave humanReview out so it takes the project default. If the human wants a task without human review, once the plan is approved call ${toolName('update_task')} with humanReview false, which asks them to confirm.`)
    }
    // A revision that leaves the flag out keeps the task's
    const keepReviewTargets = proposed.tasks.flatMap((task) => {
      const target = task.ref ? targets.get(task.ref) : undefined
      return target && keepsReview.has(task.key) ? [{ task, target }] : []
    })
    if (keepReviewTargets.length > 0) {
      const rows = await db.select({ id: tasks.id, humanReview: tasks.humanReview }).from(tasks)
        .where(inArray(tasks.id, keepReviewTargets.map(({ target }) => target.id)))
      const reviewById = new Map(rows.map(r => [r.id, r.humanReview]))
      for (const { task, target } of keepReviewTargets) {
        task.humanReview = requiresHumanReview(task.type, reviewById.get(target.id) ?? false)
      }
    }
    const { found: designs, versionIds, sent } = await this.#lookupDesigns(project, proposed)

    const [latest] = await db.select().from(plans).where(eq(plans.sessionId, session.id)).orderBy(desc(plans.version)).limit(1)
    if (latest?.status === 'proposed' && latest.projectId !== project.id) throw new ToolError('Approve or discard the current plan before proposing a plan for another project.')
    // A discarded plan's Drafts are gone, so the next version starts afresh
    const previous = latest?.status === 'discarded' || latest?.projectId !== project.id ? undefined : latest
    // What a human added to the plan's Drafts stays, whatever the revision says
    const allPreviousDeliveries = previous ? await this.#deliveriesOf(previous) : new Map<string, string>()
    const previousDeliveries = new Map([...allPreviousDeliveries].filter(([key]) => !key.startsWith(HUMAN_PLAN_KEY)))
    const { existing: parentDeliveries, promoted } = await this.#resolveParents(project, proposed, previousDeliveries)
    // A lone delivery that was renamed is the same delivery, so its tasks aren't changed
    const renamed = proposed.deliveries.length === 1 && previousDeliveries.size === 1 && parentDeliveries.size === 0
    const previousTasks = previous ? (await this.#proposedTasksOf(previous, project)).filter(t => !t.key.startsWith(HUMAN_PLAN_KEY)).map(t => renamed && t.delivery ? { ...t, delivery: proposed.deliveries[0]!.key } : t) : []
    const changes = new Map(diffPlans(previousTasks, proposed.tasks).map(c => [c.key, c.change]))
    const previousParentRows = previous ? await db.select().from(planDeliveries).where(eq(planDeliveries.planId, previous.id)) : []
    for (const delivery of proposed.deliveries) {
      delivery.dependsOn ??= previousParentRows.find(e => e.key === delivery.key)?.dependsOn ?? []
    }
    const context = await this.#dependencyContext(project, proposed, previous)
    const problems = checkPlan(proposed, found, designs, context)
    if (problems.length > 0) throw new ToolError(`The plan was not saved: ${JSON.stringify(problems)}. Fix every problem and call ${toolName('propose_plan')} again.`)

    const plan = await db.transaction(async (tx) => {
      // A tool already past the orchestrator's fence can still be in flight
      // when close stops its run. Serialize its writes with the close.
      // Reins' rows, read in the same database (D35)
      const [current] = await tx.select().from(conversations).where(eq(conversations.id, session.id)).for('update')
      if (!current) throw new ToolError('This conversation no longer exists; the plan was not saved.')
      const [active] = turnId ? await tx.select({ id: turns.id }).from(turns).where(and(eq(turns.id, turnId), ne(turns.state, 'ended'))) : []
      if (turnId ? current.closedAt || !active : current.closedAt) throw new ToolError(turnId ? 'This turn has stopped; the plan was not saved.' : 'This conversation is closed; the plan was not saved.')
      const [lockedLatest] = await tx.select({ id: plans.id, status: plans.status }).from(plans).where(eq(plans.sessionId, session.id)).orderBy(desc(plans.version)).limit(1)
      if (lockedLatest?.id !== latest?.id || lockedLatest?.status !== latest?.status) {
        throw new ToolError('The conversation\'s plan changed while this one was being saved; try proposing it again.')
      }
      // Each delivery the revision still names keeps its row; a lone delivery is
      // kept even if its key changed
      const parentIds = new Map<string, string>()
      for (const delivery of proposed.deliveries) {
        const current = parentDeliveries.get(delivery.key) ?? (renamed ? [...previousDeliveries.values()][0] : previousDeliveries.get(delivery.key))
        // A revision that leaves the mode out keeps the delivery's; a new delivery
        // without one takes the project's default (D27)
        if (current) {
          const [row] = await tx.select().from(deliveries).where(eq(deliveries.id, current)).for('update')
          if (delivery.reviewMode && delivery.reviewMode !== row!.reviewMode) {
            const taskRows = await tx.select({ status: tasks.status, prNumber: tasks.prNumber, integrationProtocol: tasks.integrationProtocol }).from(tasks).where(eq(tasks.parentId, current))
            if (reviewModeLocked(row!, taskRows)) throw new ToolError('The plan was not saved: the review mode can\'t change once a subtask in the task has submitted work or opened a PR.')
            // Only a delivery still being planned is the plan's to set: its tasks are all Drafts
            const live = previous?.status === 'approved' || taskRows.some(t => t.status !== 'draft')
            if (live && lowersMode(row!.reviewMode, delivery.reviewMode)) throw new ToolError(`The plan was not saved: it would lower ${row!.title} to ${reviewModeName(delivery.reviewMode)} review. Use ${toolName('update_parent')}, which asks the human.`)
          }
          if (delivery.reviewMode) await tx.update(deliveries).set({ reviewMode: delivery.reviewMode, updatedAt: new Date() }).where(eq(deliveries.id, current))
          await syncParentContent(tx, current, { title: delivery.title, description: delivery.summary })
          parentIds.set(delivery.key, current)
        } else {
          // A task to promote is linked now and changes only on approval
          parentIds.set(delivery.key, await createDelivery(tx, project, { taskId: promoted.get(delivery.key) ?? null, title: delivery.title, description: delivery.summary, reviewMode: delivery.reviewMode }, actor))
        }
      }
      if (previous) await tx.update(plans).set({ status: 'superseded' }).where(eq(plans.id, previous.id))
      const [row] = await tx.insert(plans).values({
        sessionId: session.id, projectId: project.id, parentId: proposed.deliveries[0] ? parentIds.get(proposed.deliveries[0].key)! : null, version: (latest?.version ?? 0) + 1, title: proposed.title, summary: proposed.summary
      }).returning()
      const planId = row!.id
      if (proposed.deliveries.length > 0) {
        await tx.insert(planDeliveries).values(proposed.deliveries.map((delivery, position) => ({ planId, key: delivery.key, parentId: parentIds.get(delivery.key)!, dependsOn: delivery.dependsOn ?? [], position })))
      }
      const humanDeliveries = [...allPreviousDeliveries].filter(([key]) => key.startsWith(HUMAN_PLAN_KEY))
      if (humanDeliveries.length > 0) await tx.insert(planDeliveries).values(humanDeliveries.map(([key, parentId], i) => ({ planId, key, parentId, position: proposed.deliveries.length + i })))
      const deliveryOf = (task: ProposedTask) => task.delivery ? parentIds.get(task.delivery)! : null
      const pinOf = (task: ProposedTask): PinRow | null => {
        if (!task.design) return null
        const id = versionIds.get(designPinKey(task.design))!
        if (isSessionPin(task.design)) {
          const version = sent.get(id)!
          return { designVersionId: null, screens: [], sessionId: task.design.sessionId, sessionVersionId: id, sessionVersion: task.design.version, components: task.design.components, sessionBranch: version.branch, sessionCommit: version.commit }
        }
        return { designVersionId: id, screens: task.design.screens }
      }

      // The previous version's tasks by key, and of those, the Drafts it
      // created (not the tasks it only revised)
      const allPreviousItems = previous
        ? await tx.select().from(planTasks).where(and(eq(planTasks.planId, previous.id), ne(planTasks.change, 'removed')))
        : []
      const previousItems = allPreviousItems.filter(r => !r.key.startsWith(HUMAN_PLAN_KEY))
      const humanItems = allPreviousItems.filter(r => r.key.startsWith(HUMAN_PLAN_KEY))
      const existing = new Map<string, string>()
      for (const r of previousItems) if (r.taskId && !r.revision) existing.set(r.key, r.taskId)
      const owned = new Set(existing.values())
      // Create or update in dependency order isn't needed: dependencies are
      // set in a second pass once every task has a number
      const ids = new Map<string, string>()
      const revising = new Set<string>()
      for (const task of proposed.tasks) {
        const target = task.ref ? targets.get(task.ref)! : null
        // A task an earlier approved version put on the board or in the
        // Backlog is revised like any other
        if (target && (target.status !== 'draft' || !owned.has(target.id))) {
          // Staged below, once every dependency has a number
          ids.set(task.key, target.id)
          revising.add(task.key)
          continue
        }
        // A ref to one of this plan's own Drafts is that Draft
        const current = target?.id ?? existing.get(task.key)
        const input = {
          title: task.title,
          description: markdownToRichText(task.description),
          implementationPlan: optionalMarkdownToRichText(task.implementationPlan),
          type: task.type,
          priority: task.priority,
          humanReview: task.humanReview,
          acceptanceCriteria: task.acceptanceCriteria
        }
        if (current) {
          const [row] = await tx.select().from(tasks).where(and(eq(tasks.id, current), isNull(tasks.deletedAt)))
          if (row && row.status === 'draft') {
            await patchTask(tx, project, current, { ...input, acceptanceCriteria: await keepCriterionIds(tx, current, task.acceptanceCriteria) }, actor)
            await setDesignPin(tx, current, pinOf(task))
            ids.set(task.key, current)
            continue
          }
          if (row) {
            // Already on the board or in the Backlog: the plan can't change it
            ids.set(task.key, current)
            continue
          }
        }
        const created = await createTask(tx, project, { ...input, parentId: deliveryOf(task) }, actor, { draft: true })
        await setDesignPin(tx, created, pinOf(task))
        ids.set(task.key, created)
      }
      const allIds = [...ids.values()]
      const taskMeta = allIds.length > 0
        ? new Map((await tx.select({ id: tasks.id, number: tasks.number, status: tasks.status }).from(tasks).where(inArray(tasks.id, allIds))).map(r => [r.id, r]))
        : new Map<string, { id: string, number: number, status: string }>()
      const numbers = new Map<string, number>()
      for (const [key, id] of ids) numbers.set(key, taskMeta.get(id)!.number!)
      // A dependency is a key in the plan, the ref of a task it revises, or
      // any other task in the project
      const keyOfRef = new Map(proposed.tasks.filter(t => t.ref).map(t => [t.ref!, t.key]))
      const numberOf = (dep: string) => numbers.get(dep) ?? numbers.get(keyOfRef.get(dep) ?? '') ?? targets.get(dep)!.number
      const revisions = new Map<string, PlanRevision>()
      for (const task of proposed.tasks) {
        const dependsOn = task.dependsOn.map(numberOf)
        if (revising.has(task.key)) {
          revisions.set(task.key, {
            title: task.title,
            description: task.description,
            ...(task.implementationPlan !== undefined && { implementationPlan: task.implementationPlan }),
            type: task.type,
            priority: task.priority,
            humanReview: task.humanReview,
            acceptanceCriteria: task.acceptanceCriteria,
            parentId: deliveryOf(task),
            dependsOn,
            design: pinOf(task)
          })
          const lowered = await revisionLowers(tx, ids.get(task.key)!, revisions.get(task.key)!)
          if (lowered) throw new ToolError(`The plan was not saved: for ${task.ref}, ${lowered}`)
          continue
        }
        const taskId = ids.get(task.key)!
        if (taskMeta.get(taskId)?.status !== 'draft') continue
        await patchTask(tx, project, taskId, { dependsOn, parentId: deliveryOf(task) }, actor)
      }
      // Removed Drafts are deleted outright (D10). A revised task the plan
      // drops is only un-staged: it was never changed.
      // A Draft the plan now makes a parent stays too
      const kept = new Set([...ids.values(), ...promoted.values()])
      for (const [, taskId] of existing) {
        if (kept.has(taskId)) continue
        const [row] = await tx.select({ status: tasks.status }).from(tasks).where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
        if (row?.status === 'draft') await deleteTaskRows(tx, taskId, actor, 'Removed from the plan')
      }
      // So are deliveries the revision dropped, once nothing is left in them
      for (const parentId of previousDeliveries.values()) {
        if ([...parentIds.values()].includes(parentId)) continue
        const [left] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).limit(1)
        if (!left) await deleteDeliveryWithParent(tx, parentId)
      }
      for (const parentId of parentIds.values()) await collapseUnstartedParent(tx, parentId)
      await this.#checkPromotions(tx, project, promoted, parentIds)
      const dropped = previousItems.filter(r => !ids.has(r.key) && !(r.taskId && kept.has(r.taskId)))
      await insertPlanTasks(tx, [
        ...proposed.tasks.map((task, position): PlanTaskWrite => {
          const change = changes.get(task.key) ?? 'added'
          if (change === 'removed') throw new Error('A proposed task cannot be removed')
          return { planId, key: task.key, taskId: ids.get(task.key)!, change, position, revision: revisions.get(task.key) ?? null }
        }),
        ...dropped.map((r, i) => ({ planId, key: r.key, taskId: r.revision ? r.taskId : null, change: 'removed' as const, position: proposed.tasks.length + i })),
        ...humanItems.flatMap((r, i) => r.taskId ? [{ planId, key: r.key, taskId: r.taskId, change: 'unchanged' as const, revision: null, position: proposed.tasks.length + dropped.length + i }] : [])
      ])
      await appendAudit(tx, { projectId: project.id, actor }, auditEvent('plan.proposed', { planId, version: row!.version, tasks: proposed.tasks.length, revises: revisions.size }))
      return row!
    })

    const full = await this.toPlan(plan)
    this.#d.events.publish({ type: 'plan.updated', plan: full })
    const planned = new Set(full.deliveries.map(e => e.id))
    for (const delivery of await listDeliveries(db, project)) {
      if (planned.has(delivery.id)) this.#d.events.publish({ type: 'delivery.updated', delivery })
    }
    await this.#publishTasks(full)
    await this.publishDrafts(project.id)
    return {
      ok: true, planId: plan.id, version: plan.version, title: plan.title, summary: plan.summary,
      tasks: full.tasks.map(t => ({ key: t.key, ref: t.ref, change: t.change, revises: t.revises })),
      message: 'The plan is saved and shown to the human for approval. Tell them what you proposed and why.',
      // What Reins shows in the conversation: the message proposing the plan
      attachment: { app: 'factory', kind: 'plan', id: plan.id, text: proposed.summary || `Proposed plan v${plan.version}: ${proposed.title}` }
    }
  }

  // Approve plan (design/plan.md): human only. Its Drafts go to the board
  // (Ready) or to the Backlog for later or for refining. Tasks it revises
  // get their staged edits first, then go the same way, except that a revised
  // Ready task stays in Ready.
  // `via` is the PM run that carried out the human's say-so in chat
  async approve(planId: string, actor: Actor, to: 'ready' | 'backlog' = 'ready', via: { runId: string } | null = null): Promise<Plan> {
    requireHuman(actor, () => new ApiFailure(409, { code: 'transition_rejected', reason: { code: 'actor_not_allowed', actor: null, event: 'approve' } }))
    const { db } = this.#d
    const [plan] = await db.select().from(plans).where(eq(plans.id, planId))
    if (!plan) throw notFound()
    if (plan.status !== 'proposed') throw new ApiFailure(409, { code: 'conflict', constraint: `plan_${plan.status}` })
    const [project] = await db.select().from(projects).where(eq(projects.id, plan.projectId))
    if (!project) throw notFound()
    await withInvalidatedDeliveries(db, this.#d.events, invalidatedDeliveries => db.transaction(async (tx) => {
      await tx.select().from(conversations).where(eq(conversations.id, plan.sessionId)).for('update')
      const [current] = await tx.select().from(plans).where(eq(plans.id, planId)).for('update')
      if (current?.status !== 'proposed') throw new ApiFailure(409, { code: 'conflict', constraint: `plan_${current?.status}` })
      const items = await tx.select().from(planTasks).where(and(eq(planTasks.planId, planId), ne(planTasks.change, 'removed')))
      const proposed = await this.#planProposal(current, project, tx)
      // A revised task someone has since claimed, moved on or deleted can't
      // take the plan's edits; nothing is written then. The lock holds off a
      // claim until these edits are in.
      const refused: { code: string, key: string, ref: string, message: string }[] = []
      for (const item of items) {
        if (!item.taskId || !item.revision) continue
        const [row] = await tx.select(revisionFields).from(tasks).where(eq(tasks.id, item.taskId)).for('update')
        const ref = proposed.tasks.find(t => t.key === item.key)?.ref ?? item.key
        const found: PlanRef = row && !row.deletedAt ? { kind: 'task', status: row.status, pickedUp: hasWork(row) || await hasRunHistory(tx, item.taskId) } : { kind: 'deleted' }
        const problem = revisionProblem(item.key, ref, found)
        if (problem) refused.push({ code: problem.code, key: item.key, ref, message: 'message' in problem ? problem.message : `${ref} can't be revised.` })
        const lowered = !problem && await revisionLowers(tx, item.taskId, item.revision)
        if (lowered) refused.push({ code: 'lowers_gate', key: item.key, ref, message: `For ${ref}, ${lowered}` })
      }
      if (refused.length) throw new ApiFailure(409, { code: 'plan_not_approvable', problems: refused })
      const problems = checkPlanDeliveryDependencies(proposed, await this.#dependencyContext(project, proposed, current, tx))
      if (problems.length) throw new ApiFailure(409, { code: 'invalid_dependencies', problems })

      for (const item of items) {
        if (!item.taskId) continue
        if (item.revision) await reviseTask(tx, project, item.taskId, item.revision, { planId, version: current.version }, actor, invalidatedDeliveries)
        const [row] = await tx.select({ status: tasks.status }).from(tasks).where(and(eq(tasks.id, item.taskId), isNull(tasks.deletedAt)))
        if (row?.status === 'draft') await transitionTask(tx, item.taskId, { type: to === 'ready' ? 'approve' : 'accept' }, actor, { invalidatedDeliveries })
        // Revised Backlog tasks, and plans proposed before Drafts existed
        else if (row?.status === 'backlog' && to === 'ready') await transitionTask(tx, item.taskId, { type: 'approve' }, actor, { invalidatedDeliveries })
      }
      const parentIds = await this.#deliveriesOf(current, tx)
      // A parent the plan made or would promote was deleted since: its
      // subtasks would land on their own, so don't do that quietly
      const gone = await tx.select({ key: planDeliveries.key }).from(planDeliveries).where(and(eq(planDeliveries.planId, current.id), isNull(planDeliveries.parentId)))
      if (gone.length > 0) throw new ApiFailure(409, { code: 'invalid_input', issues: [{ message: 'The task this plan would give subtasks to has gone. Ask for the plan again.' }] })
      for (const parentId of parentIds.values()) await this.#promote(tx, project, parentId, actor)
      for (const delivery of proposed.deliveries) {
        const parentId = parentIds.get(delivery.key)!
        await replaceDeliveryDependencies(tx, project.id, parentId, (delivery.dependsOn ?? []).map(dep => parentIds.get(dep) ?? dep))
      }
      await recordApproval(tx, planId, { approvedBy: actor, approvedAt: new Date() })
      await appendAudit(tx, { projectId: current.projectId, actor }, auditEvent('plan.approved', { planId, version: current.version, to, ...(via && { viaPmRun: via.runId }) }))
    }))
    const full = await this.toPlan((await db.select().from(plans).where(eq(plans.id, planId)))[0]!)
    this.#d.events.publish({ type: 'plan.updated', plan: full })
    await this.#publishTasks(full)
    // Approving the plan closes its conversation, which is Reins'
    await this.#d.reins.planApproved(plan.sessionId).catch(error => console.error(`Closing conversation ${plan.sessionId} after its plan's approval failed`, error))
    await this.publishDrafts(plan.projectId)
    this.#d.wake(full.tasks.flatMap(t => t.taskId ? [t.taskId] : []))
    return full
  }

  // Discard plan: human only. The Drafts it created are deleted outright
  // (D10); tasks it only revised keep what they have, and a Draft revised
  // from another session goes back to that session.
  async discard(planId: string, actor: Actor): Promise<Plan> {
    requireHuman(actor, () => new ApiFailure(409, { code: 'conflict', constraint: 'plan_discard_human_only' }))
    const { db, events } = this.#d
    const [plan] = await db.select().from(plans).where(eq(plans.id, planId))
    if (!plan) throw notFound()
    if (plan.status !== 'proposed') throw new ApiFailure(409, { code: 'conflict', constraint: `plan_${plan.status}` })
    const deleted = await db.transaction(async (tx) => {
      await tx.select().from(conversations).where(eq(conversations.id, plan.sessionId)).for('update')
      const [current] = await tx.select().from(plans).where(eq(plans.id, planId)).for('update')
      if (current?.status !== 'proposed') throw new ApiFailure(409, { code: 'conflict', constraint: `plan_${current?.status}` })
      const items = await tx.select().from(planTasks).where(and(eq(planTasks.planId, planId), ne(planTasks.change, 'removed')))
      const removed: string[] = []
      for (const item of items) {
        if (!item.taskId || item.revision) continue
        const [row] = await tx.select({ status: tasks.status }).from(tasks).where(and(eq(tasks.id, item.taskId), isNull(tasks.deletedAt))).for('update')
        if (row?.status !== 'draft') continue
        await deleteTaskRows(tx, item.taskId, actor, 'Plan discarded')
        removed.push(item.taskId)
      }
      // So are its deliveries, once nothing is left in them
      for (const parentId of (await this.#deliveriesOf(current, tx)).values()) {
        const [left] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).limit(1)
        if (!left) await deleteDeliveryWithParent(tx, parentId)
      }
      await tx.update(plans).set({ status: 'discarded' }).where(eq(plans.id, planId))
      await appendAudit(tx, { projectId: current.projectId, actor }, auditEvent('plan.discarded', { planId, version: current.version, deleted: removed.length }))
      return removed
    })
    for (const taskId of deleted) events.publish({ type: 'task.deleted', taskId, projectId: plan.projectId })
    const full = await this.toPlan((await db.select().from(plans).where(eq(plans.id, planId)))[0]!)
    events.publish({ type: 'plan.updated', plan: full })
    await this.#publishTasks(full)
    // Its conversation's state follows; Reins tells the web (D36)
    await this.#d.reins.planChanged(plan.sessionId).catch(error => console.error(`Republishing conversation ${plan.sessionId} after its plan was discarded failed`, error))
    await this.publishDrafts(plan.projectId)
    return full
  }

  // The plan's tasks that still exist, e.g. after approval moves them on
  async #publishTasks(plan: Plan): Promise<void> {
    const ids = plan.tasks.flatMap(t => t.taskId ? [t.taskId] : [])
    const loaded = await loadTasks(this.#d.db, ids)
    const parents = [...new Set(loaded.flatMap(t => t.parentTask ? [t.parentTask.id] : []))]
    for (const task of [...loaded, ...await loadTasks(this.#d.db, parents)]) this.#d.events.publish({ type: 'task.updated', task })
  }

  async toPlan(row: PlanRow, db: Executor = this.#d.db): Promise<Plan> {
    return (await this.toPlans([row], db))[0]!
  }

  // Plans across one or more projects, such as a global session's versions
  async toPlans(rows: PlanRow[], db: Executor = this.#d.db): Promise<Plan[]> {
    if (rows.length === 0) return []
    const planIds = rows.map(r => r.id)
    const projectIds = [...new Set(rows.map(r => r.projectId))]
    const [projectRows, itemRows, snapshotRows, allDeliveries] = await Promise.all([
      db.select({ id: projects.id, prefix: projects.prefix }).from(projects).where(inArray(projects.id, projectIds)),
      db.select({
        item: planTasks,
        task: { id: tasks.id, number: tasks.number, parentId: tasks.parentId, title: tasks.title, description: tasks.description, implementationPlan: tasks.implementationPlan, status: tasks.status, priority: tasks.priority, humanReview: tasks.humanReview }
      }).from(planTasks).leftJoin(tasks, eq(tasks.id, planTasks.taskId))
        .where(inArray(planTasks.planId, planIds)).orderBy(asc(planTasks.position)),
      db.select().from(planDeliveries).where(inArray(planDeliveries.planId, planIds)).orderBy(asc(planDeliveries.position)),
      db.select({ id: deliveries.id, title: deliveries.title, reviewMode: deliveries.reviewMode }).from(deliveries).where(and(inArray(deliveries.projectId, projectIds), isNotNull(deliveries.reviewMode)))
    ])
    const ids = [...new Set(itemRows.flatMap(i => i.task ? [i.task.id] : []))]
    const depRows = ids.length > 0
      ? await db.select({ taskId: taskDependencies.taskId, number: tasks.number }).from(taskDependencies)
          .innerJoin(tasks, eq(tasks.id, taskDependencies.dependsOnId)).where(inArray(taskDependencies.taskId, ids))
      : []
    const projectById = new Map(projectRows.map(p => [p.id, p]))
    const itemsOf = Map.groupBy(itemRows, i => i.item.planId)
    const snapshotsOf = Map.groupBy(snapshotRows, e => e.planId)
    const deps = Map.groupBy(depRows, d => d.taskId)
    const deliveryOf = new Map(allDeliveries.map(e => [e.id, e]))
    return rows.map((row) => {
      const project = projectById.get(row.projectId)
      const snapshots = snapshotsOf.get(row.id) ?? []
      const keyed = deliveryKeys(row, snapshots)
      const items = itemsOf.get(row.id) ?? []
      const dependenciesOf = (key: string) => (snapshots.find(e => e.key === key)?.dependsOn ?? []).map((dep) => {
        const id = keyed.get(dep) ?? dep
        return { id, title: deliveryOf.get(id)?.title ?? dep }
      })
      return {
        id: row.id,
        sessionId: row.sessionId,
        projectId: row.projectId,
        parentId: row.parentId,
        version: row.version,
        title: row.title,
        summary: row.summary,
        status: row.status,
        approvedAt: row.approvedAt?.toISOString() ?? null,
        deliveries: [...keyed].flatMap(([key, id]) => {
          const delivery = deliveryOf.get(id)
          return delivery ? [{ key, id, title: delivery.title, reviewMode: delivery.reviewMode, dependsOn: dependenciesOf(key) }] : []
        }),
        // A revised task shows the plan's staged edits, not what it has now
        tasks: items.map(({ item, task }) => ({
          key: item.key,
          change: item.change,
          revises: Boolean(item.revision),
          taskId: task?.id ?? null,
          parentId: item.revision ? item.revision.parentId : task?.parentId ?? null,
          ref: task && project ? taskRef(project.prefix, task.number) : null,
          title: item.revision?.title ?? task?.title ?? item.key,
          description: item.revision ? item.revision.description : richTextToMarkdown(task?.description ?? null),
          implementationPlan: item.revision ? item.revision.implementationPlan ?? '' : richTextToMarkdown(task?.implementationPlan ?? null),
          status: task?.status ?? null,
          priority: item.revision?.priority ?? task?.priority ?? 'medium',
          humanReview: item.revision?.humanReview ?? task?.humanReview ?? false,
          dependsOn: !project
            ? []
            : item.revision
              ? item.revision.dependsOn.map(n => taskRef(project.prefix, n))
              : (task ? deps.get(task.id) ?? [] : []).map(d => taskRef(project.prefix, d.number))
        })),
        createdAt: row.createdAt.toISOString()
      }
    })
  }

  async #proposedTasksOf(plan: PlanRow, project: ProjectRow, db: Executor = this.#d.db, fullPlan?: Plan): Promise<ProposedTask[]> {
    const [full, deliveryKeyMap, planTaskRows] = await Promise.all([
      fullPlan ? Promise.resolve(fullPlan) : this.toPlan(plan, db),
      this.#deliveriesOf(plan, db),
      db.select().from(planTasks).where(eq(planTasks.planId, plan.id))
    ])
    const keyOf = new Map([...deliveryKeyMap].map(([key, id]) => [id, key]))
    const keys = new Map(full.tasks.filter(t => t.ref).map(t => [t.ref!, t.key]))
    const revisions = new Map(planTaskRows.map(r => [r.key, r.revision]))
    const pinIds = [...revisions.values()].flatMap(r => r?.design?.designVersionId ? [r.design.designVersionId] : [])
    const draftTaskIds = full.tasks.flatMap(item => item.change !== 'removed' && item.taskId && !revisions.get(item.key) ? [item.taskId] : [])
    const [pinned, loadedTasks] = await Promise.all([
      pinIds.length > 0
        ? db.select({ id: designVersions.id, version: designVersions.version, number: tasks.number }).from(designVersions)
            .innerJoin(tasks, eq(tasks.id, designVersions.taskId)).where(inArray(designVersions.id, pinIds))
        : [],
      draftTaskIds.length > 0 ? loadTasks(db, draftTaskIds) : []
    ])
    const pinnedById = new Map(pinned.map(p => [p.id, p]))
    const taskById = new Map(loadedTasks.map(t => [t.id, t]))
    const pinOf = (pin: PinRow | null | undefined): DesignPin | undefined => {
      if (pin?.sessionId) return { sessionId: pin.sessionId, version: pin.sessionVersion!, components: pin.components ?? [] }
      const row = pin?.designVersionId ? pinnedById.get(pin.designVersionId) : undefined
      return row && pin ? { taskRef: taskRef(project.prefix, row.number), version: row.version, screens: pin.screens } : undefined
    }
    const result: ProposedTask[] = []
    for (const item of full.tasks) {
      if (item.change === 'removed' || !item.taskId) continue
      const revision = revisions.get(item.key)
      if (revision) {
        result.push({
          ...revision,
          design: pinOf(revision.design),
          key: item.key,
          ref: item.ref!,
          delivery: revision.parentId ? keyOf.get(revision.parentId) ?? revision.parentId : undefined,
          dependsOn: revision.dependsOn.map(n => taskRef(project.prefix, n)).map(ref => keys.get(ref) ?? ref)
        })
        continue
      }
      const task = taskById.get(item.taskId)
      if (!task) continue
      result.push({
        key: item.key,
        delivery: task.parentId ? keyOf.get(task.parentId) ?? task.parentId : undefined,
        title: task.title,
        description: richTextToMarkdown(task.description),
        ...(task.implementationPlan ? { implementationPlan: richTextToMarkdown(task.implementationPlan) } : {}),
        type: task.type,
        priority: task.priority,
        humanReview: task.humanReview,
        acceptanceCriteria: task.acceptanceCriteria.map(c => c.checkedByHuman ? { text: c.text, checkedByHuman: true } : c.text),
        dependsOn: task.dependsOn.map(ref => keys.get(ref) ?? ref),
        design: task.design ? proposedPin(task.design) : undefined
      })
    }
    return result
  }

  // Looks up every existing-task ref the plan names, for checkPlan, and the
  // tasks the valid ones point at
  async #lookupRefs(project: ProjectRow, plan: ProposedPlan): Promise<{ found: Map<string, PlanRef>, targets: Map<string, RefTarget> }> {
    const { db } = this.#d
    const keys = new Set(plan.tasks.map(t => t.key))
    const names = [...new Set([
      ...plan.tasks.flatMap(t => t.ref ? [t.ref] : []),
      ...plan.tasks.flatMap(t => t.dependsOn.filter(dep => !keys.has(dep) && TASK_REF_PATTERN.test(dep)))
    ])]
    const found = new Map<string, PlanRef>()
    const targets = new Map<string, RefTarget>()
    if (names.length === 0) return { found, targets }
    const parsed = names.map(name => ({ name, ref: parseTaskRef(name) }))
    const otherPrefixes = [...new Set(parsed.flatMap(p => p.ref && p.ref.prefix !== project.prefix ? [p.ref.prefix] : []))]
    const sameNumbers = [...new Set(parsed.flatMap(p => p.ref && p.ref.prefix === project.prefix ? [p.ref.number] : []))]
    const [[current], otherProjects, sameRows] = await Promise.all([
      db.select({ nextTaskNumber: projects.nextTaskNumber }).from(projects).where(eq(projects.id, project.id)),
      otherPrefixes.length > 0 ? db.select({ prefix: projects.prefix, name: projects.name }).from(projects).where(inArray(projects.prefix, otherPrefixes)) : [],
      sameNumbers.length > 0
        ? db.select({ id: tasks.id, number: tasks.number, ...revisionFields }).from(tasks)
            .where(and(eq(tasks.projectId, project.id), inArray(tasks.number, sameNumbers)))
        : []
    ])
    const unleasedIds = sameRows.filter(r => !r.deletedAt && !hasWork(r)).map(r => r.id)
    const ranRows = unleasedIds.length > 0
      ? await db.selectDistinct({ taskId: runs.taskId }).from(runs).where(inArray(runs.taskId, unleasedIds))
      : []
    const hasRun = new Set(ranRows.map(r => r.taskId!))
    const otherByPrefix = new Map(otherProjects.map(p => [p.prefix, p.name]))
    const rowByNumber = new Map(sameRows.map(r => [r.number, r]))
    for (const { name, ref } of parsed) {
      if (!ref) {
        found.set(name, { kind: 'unknown' })
        continue
      }
      if (ref.prefix !== project.prefix) {
        const other = otherByPrefix.get(ref.prefix)
        found.set(name, other ? { kind: 'other_project', project: other } : { kind: 'unknown' })
        continue
      }
      const row = rowByNumber.get(ref.number)
      if (row && !row.deletedAt) {
        found.set(name, { kind: 'task', status: row.status, pickedUp: hasWork(row) || hasRun.has(row.id) })
        targets.set(name, { id: row.id, number: row.number!, status: row.status })
      } else {
        // Backlog tasks are deleted outright, but their number stays used
        found.set(name, row || (ref.number > 0 && ref.number < (current?.nextTaskNumber ?? 0)) ? { kind: 'deleted' } : { kind: 'unknown' })
      }
    }
    return { found, targets }
  }

  // Looks up every design version the plan pins, for checkPlan, and the IDs
  // of the ones that exist. Only this project's design tasks count.
  async #lookupDesigns(project: ProjectRow, plan: ProposedPlan): Promise<{ found: Map<string, DesignPinTarget>, versionIds: Map<string, string>, sent: Map<string, DesignVersion> }> {
    const sent = new Map<string, DesignVersion>()
    const { db } = this.#d
    const found = new Map<string, DesignPinTarget>()
    const versionIds = new Map<string, string>()
    const pins = new Map<string, DesignTaskPin>()
    const sessionPins = new Map<string, SessionDesignPin>()
    for (const task of plan.tasks) {
      if (!task.design) continue
      const key = designPinKey(task.design)
      if (isSessionPin(task.design)) sessionPins.set(key, task.design)
      else if (!pins.has(key)) pins.set(key, task.design)
    }
    // A session's versions, read through Design (D41): unknown when it has none
    const link = this.#d.design?.() ?? null
    for (const sessionId of new Set([...sessionPins.values()].map(p => p.sessionId))) {
      const versions = link
        ? await link.listVersions(sessionId).catch((error: unknown) => {
            if (error instanceof Error && 'status' in error && error.status === 404) return []
            throw error
          })
        : []
      for (const [key, pin] of sessionPins) {
        if (pin.sessionId !== sessionId) continue
        const version = versions.find(v => v.number === pin.version)
        found.set(key, version ? { kind: 'session_version', covers: version.covers.map(c => ({ componentId: c.componentId, storyIds: c.stories.map(s => s.id) })) } : { kind: 'unknown' })
        if (version) {
          versionIds.set(key, version.id)
          sent.set(version.id, version)
        }
      }
      // What the session's pins show until Design sends its next version
      await recordSessionHead(db, sessionId, versions)
    }
    if (pins.size === 0) return { found, versionIds, sent }
    const numbers = [...new Set([...pins.values()].flatMap((pin) => {
      const ref = parseTaskRef(pin.taskRef)
      return ref && ref.prefix === project.prefix ? [ref.number] : []
    }))]
    const taskRows = numbers.length > 0
      ? await db.select({ id: tasks.id, number: tasks.number, type: tasks.type, status: tasks.status }).from(tasks)
          .where(and(eq(tasks.projectId, project.id), inArray(tasks.number, numbers), isNull(tasks.deletedAt)))
      : []
    const taskByNumber = new Map(taskRows.map(r => [r.number, r]))
    const designTaskIds = taskRows.filter(r => r.type === 'design').map(r => r.id)
    const versionRows = designTaskIds.length > 0
      ? await db.select({ id: designVersions.id, taskId: designVersions.taskId, version: designVersions.version, status: designVersions.status })
          .from(designVersions).where(inArray(designVersions.taskId, designTaskIds))
      : []
    const versionByKey = new Map(versionRows.map(v => [`${v.taskId}:${v.version}`, v]))
    for (const [key, pin] of pins) {
      const ref = parseTaskRef(pin.taskRef)
      const row = ref && ref.prefix === project.prefix ? taskByNumber.get(ref.number) : undefined
      if (!row) {
        found.set(key, { kind: 'unknown' })
        continue
      }
      if (row.type !== 'design') {
        found.set(key, { kind: 'not_design', status: row.status })
        continue
      }
      const version = versionByKey.get(`${row.id}:${pin.version}`)
      found.set(key, version ? { kind: 'version', status: version.status } : { kind: 'unknown' })
      if (version) versionIds.set(key, version.id)
    }
    return { found, versionIds, sent }
  }

  // Resolves refs on a plan's parents (D31): existing parents by their
  // delivery record, and the tasks to promote once the plan is approved. Fills
  // in what the PM may leave out, and checks the shape a parent must have.
  async #resolveParents(project: ProjectRow, proposed: ProposedPlan, previousDeliveries: ReadonlyMap<string, string>): Promise<{ existing: Map<string, string>, promoted: Map<string, string> }> {
    const { db } = this.#d
    const existing = new Map<string, string>()
    const promoted = new Map<string, string>()
    const subTasks = (key: string) => proposed.tasks.filter(t => t.delivery === key).length
    for (const parent of proposed.deliveries) {
      if (parent.ref) {
        const target = await taskByRef(db, project, parent.ref)
        if (!target) throw new ToolError(`The plan was not saved: there is no task ${parent.ref} in this project.`)
        if (isParent(target)) {
          existing.set(parent.key, target.id)
          parent.title ||= target.title
          parent.summary ||= richTextToMarkdown(target.description)
          // Left out, a parent keeps what it waits on
          parent.dependsOn ??= (await db.select({ id: deliveryDependencies.dependsOnParentId }).from(deliveryDependencies).where(eq(deliveryDependencies.parentId, target.id))).map(d => d.id)
          continue
        }
        const refusal = await promotionRefusal(db, target)
        if (refusal) throw new ToolError(`The plan was not saved: ${parent.ref}: ${refusal}`)
        if (target.deliveryReviewMode !== null && ![...previousDeliveries.values()].includes(target.id)) throw new ToolError(`The plan was not saved: another plan already gives ${parent.ref} subtasks. Wait for that plan, or use it.`)
        promoted.set(parent.key, target.id)
        parent.title ||= target.title
        parent.summary ||= richTextToMarkdown(target.description)
      }
      if (parent.asParent && subTasks(parent.key) < 2) throw new ToolError(`The plan was not saved: ${parent.title || parent.key} needs at least two subtasks. A single unit of work is one task, not a task with one subtask.`)
    }
    // Refs of existing parents, for the delivery records dependencies are stored
    // on. A key in this plan may look like a ref.
    const keys = new Set(proposed.deliveries.map(e => e.key))
    for (const parent of proposed.deliveries) {
      if (!parent.dependsOn) continue
      parent.dependsOn = await Promise.all(parent.dependsOn.map(async (dep) => {
        if (keys.has(dep) || !TASK_REF_PATTERN.test(dep)) return dep
        const target = await taskByRef(db, project, dep.toUpperCase())
        if (!target || target.deliveryReviewMode === null) throw new ToolError(`The plan was not saved: ${dep} isn't a task with subtasks.`)
        return target.id
      }))
    }
    return { existing, promoted }
  }

  // What approving would do to the dependency graph, seen when the plan is
  // proposed: a promoted task's dependencies move to its first sub-task
  async #checkPromotions(tx: Executor, project: ProjectRow, promoted: ReadonlyMap<string, string>, parentIds: ReadonlyMap<string, string>) {
    const changed = new Map<string, string[]>()
    for (const [key, taskId] of promoted) {
      const [first] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, parentIds.get(key)!), isNull(tasks.deletedAt))).orderBy(asc(tasks.number)).limit(1)
      if (!first) continue
      const edges = await tx.select().from(taskDependencies).where(inArray(taskDependencies.taskId, [taskId, first.id]))
      changed.set(taskId, [])
      changed.set(first.id, [...new Set(edges.map(e => e.dependsOnId))].filter(id => id !== first.id))
    }
    if (changed.size === 0) return
    await checkParentCycles(tx, project, { changed, promoting: new Set(promoted.values()) }).catch((error: unknown) => {
      if (error instanceof ApiFailure) throw new ToolError(`The plan was not saved: ${JSON.stringify(error.body)}`)
      throw error
    })
  }

  // The approved plan makes a parent of a task it named. A parent's tasks with
  // no parent row can only be a target that went away: don't lose that quietly.
  async #promote(tx: Executor, project: ProjectRow, parentId: string, actor: Actor) {
    // An unlisted parent has nothing to promote
    const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, parentId), isNotNull(tasks.number)))
    const row = task && { task }
    if (row && isParent(row.task)) return
    const subs = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.parentId, parentId), isNull(tasks.deletedAt))).orderBy(asc(tasks.number))
    if (!row) {
      if (subs.length > 1) throw new ApiFailure(409, { code: 'invalid_input', issues: [{ message: 'The task this plan would give subtasks to has gone. Ask for the plan again.' }] })
      return
    }
    if (!subs[0]) throw new ApiFailure(409, { code: 'invalid_input', issues: [{ message: `${row.task.title} has no subtasks left to include.` }] })
    await promoteToParent(tx, project, row.task, subs[0].id, actor)
  }

  async #planProposal(plan: PlanRow, project: ProjectRow, db: Executor = this.#d.db): Promise<ProposedPlan> {
    const [full, snapshots] = await Promise.all([
      this.toPlan(plan, db),
      db.select().from(planDeliveries).where(eq(planDeliveries.planId, plan.id))
    ])
    const snapshotByKey = new Map(snapshots.map(s => [s.key, s]))
    return { title: plan.title, summary: plan.summary, tasks: await this.#proposedTasksOf(plan, project, db, full),
      deliveries: full.deliveries.map(e => ({ key: e.key, title: e.title, summary: '', dependsOn: snapshotByKey.get(e.key)?.dependsOn ?? [] })) }
  }

  async #dependencyContext(project: ProjectRow, proposed: ProposedPlan, previous?: PlanRow, db: Executor = this.#d.db): Promise<PlanDependencyContext> {
    const [deliveryRows, edges, rows, deps, previousItems, previousDeliveries] = await Promise.all([
      db.select().from(deliveries).where(and(eq(deliveries.projectId, project.id), isNotNull(deliveries.reviewMode))),
      db.select().from(deliveryDependencies).innerJoin(deliveries, eq(deliveries.id, deliveryDependencies.parentId)).where(eq(deliveries.projectId, project.id)),
      db.select().from(tasks).where(and(eq(tasks.projectId, project.id), isNull(tasks.deletedAt))),
      db.select().from(taskDependencies).innerJoin(tasks, eq(tasks.id, taskDependencies.taskId)).where(eq(tasks.projectId, project.id)),
      previous ? db.select().from(planTasks).where(and(eq(planTasks.planId, previous.id), ne(planTasks.change, 'removed'))) : Promise.resolve([]),
      previous ? this.#deliveriesOf(previous, db) : Promise.resolve(new Map<string, string>())
    ])
    const renamed = proposed.deliveries.length === 1 && previousDeliveries.size === 1
    const taskIds = new Map(previousItems.flatMap(t => t.taskId ? [[t.key, t.taskId] as const] : []))
    const rowNumberById = new Map(rows.map(r => [r.id, r.number]))
    const proposedKeys = new Set(proposed.tasks.map(p => p.key))
    const proposedRefs = new Set(proposed.tasks.flatMap(p => p.ref ? [p.ref] : []))
    const removedDrafts = new Set(previousItems.filter(t => !t.key.startsWith(HUMAN_PLAN_KEY) && !proposedKeys.has(t.key) && !proposedRefs.has(taskRef(project.prefix, (t.taskId ? rowNumberById.get(t.taskId) : undefined) ?? 0)) && !t.revision).map(t => t.taskId))
    const edgesByDelivery = Map.groupBy(edges, d => d.delivery_dependencies.parentId)
    const depsByTask = Map.groupBy(deps, d => d.task_dependencies.taskId)
    const parentDeliveryByTask = new Map(deliveryRows.flatMap(e => listedTaskId(e) ? [[e.id, e.id] as const] : []))
    return {
      deliveries: new Map(deliveryRows.map(e => [e.id, (edgesByDelivery.get(e.id) ?? []).map(d => d.delivery_dependencies.dependsOnParentId)])),
      titles: new Map(deliveryRows.map(e => [e.id, e.title])),
      parentIds: new Map(proposed.deliveries.flatMap((e) => {
        const id = renamed ? [...previousDeliveries.values()][0] : previousDeliveries.get(e.key)
        return id ? [[e.key, id] as const] : []
      })),
      taskIds,
      refIds: new Map(rows.flatMap(t => t.number === null ? [] : [[taskRef(project.prefix, t.number), t.id] as const])),
      tasks: rows.filter(t => t.status !== 'draft' || !removedDrafts.has(t.id)).map(t => ({
        id: t.id, type: t.type, parentId: t.parentId, status: t.status, parentOf: isParent(t) ? parentDeliveryByTask.get(t.id) ?? null : null,
        dependsOn: (depsByTask.get(t.id) ?? []).map(d => d.task_dependencies.dependsOnId)
      }))
    }
  }

  // A plan's deliveries by key, in order. Plans saved before plan_deliveries have
  // only plans.parentId, under ONLY_DELIVERY.
  async #deliveriesOf(plan: PlanRow, db: Executor = this.#d.db): Promise<Map<string, string>> {
    return deliveryKeys(plan, await db.select().from(planDeliveries).where(eq(planDeliveries.planId, plan.id)).orderBy(asc(planDeliveries.position)))
  }
}

// Each delivery key of a plan and the delivery it made. Plans saved before plan_deliveries
// existed have no rows, only plans.parentId.
function deliveryKeys(plan: Pick<PlanRow, 'parentId'>, rows: (typeof planDeliveries.$inferSelect)[]): Map<string, string> {
  if (rows.length === 0) return new Map(plan.parentId ? [[ONLY_DELIVERY, plan.parentId]] : [])
  return new Map(rows.filter(r => r.parentId).map(r => [r.key, r.parentId!]))
}

// Check the same facts on proposal and again under lock at approval.
const revisionFields = {
  status: tasks.status, deletedAt: tasks.deletedAt, leaseRunId: tasks.leaseRunId,
  leaseEpoch: tasks.leaseEpoch, branch: tasks.branch, prNumber: tasks.prNumber
}

function hasWork(row: Pick<TaskRow, 'leaseRunId' | 'leaseEpoch' | 'branch' | 'prNumber'>): boolean {
  return row.leaseRunId !== null || row.leaseEpoch > 0 || row.branch !== null || row.prNumber !== null
}

async function hasRunHistory(db: Executor, taskId: string): Promise<boolean> {
  const [run] = await db.select({ id: runs.id }).from(runs).where(eq(runs.taskId, taskId)).limit(1)
  return Boolean(run)
}

// Writes a plan's staged edits to the task it revises, keeping criterion IDs
// where the text is unchanged
async function reviseTask(tx: Executor, project: ProjectRow, taskId: string, revision: PlanRevision, plan: { planId: string, version: number }, actor: Actor, invalidatedDeliveries: InvalidatedDeliveries): Promise<void> {
  await patchTask(tx, project, taskId, {
    title: revision.title,
    description: markdownToRichText(revision.description),
    implementationPlan: optionalMarkdownToRichText(revision.implementationPlan),
    type: revision.type,
    priority: revision.priority,
    humanReview: revision.humanReview,
    parentId: revision.parentId,
    dependsOn: revision.dependsOn,
    acceptanceCriteria: await keepCriterionIds(tx, taskId, revision.acceptanceCriteria)
  }, actor, { invalidatedDeliveries })
  // Revisions saved before pins existed leave the task's pin alone
  if (revision.design !== undefined) await setDesignPin(tx, taskId, revision.design)
  await appendAudit(tx, { projectId: project.id, taskId, actor }, auditEvent('task.revised', { ...plan, fields: ['title', 'description', 'implementationPlan', 'type', 'priority', 'humanReview', 'acceptanceCriteria', 'parentId', 'dependsOn', ...(revision.design !== undefined ? ['design'] : [])] }))
}

async function keepCriterionIds(tx: Executor, taskId: string, texts: (string | { text: string, checkedByHuman?: boolean | undefined })[]) {
  return matchCriteria(await taskCriteria(tx, taskId), texts)
}

// How a revision would lower a gate on the task it revises, or null. A plan
// can raise a gate but never lower one on existing work: that takes
// update_task's confirm card, which names it (D30).
async function revisionLowers(tx: Executor, taskId: string, revision: PlanRevision): Promise<string | null> {
  const [row] = await tx.select({ task: tasks, mode: deliveries.reviewMode }).from(tasks).leftJoin(deliveries, eq(deliveries.id, tasks.parentId)).where(eq(tasks.id, taskId))
  if (!row) return null
  const [delivery] = revision.parentId ? await tx.select({ mode: deliveries.reviewMode }).from(deliveries).where(eq(deliveries.id, revision.parentId)) : []
  const criteria = await tx.select().from(acceptanceCriteria).where(eq(acceptanceCriteria.taskId, taskId))
  const lowered = taskGatesLowered({ ...row.task, mode: row.mode, criteria }, {
    type: revision.type,
    humanReview: revision.humanReview,
    acceptanceCriteria: await keepCriterionIds(tx, taskId, revision.acceptanceCriteria),
    ...(revision.parentId !== row.task.parentId && { movesTo: { mode: delivery?.mode ?? null } })
  })
  return lowered.length ? `the plan would ${lowered.join('; ')}. Use ${toolName('update_task')}, which asks the human.` : null
}

// A task's pin as a plan proposes it again
function proposedPin(pin: TaskDesignPin): DesignPin {
  if (pin.taskRef === null) return { sessionId: pin.sessionId, version: pin.version, components: pin.components.map(c => ({ componentId: c.componentId, storyIds: c.storyIds })) }
  return { taskRef: pin.taskRef, version: pin.version, screens: pin.screens }
}
