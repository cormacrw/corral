import type { AuditAction, AuditDetails, DeliveryActivityItem, InboxArtifact, InboxSince, PmMessageItem, ReleaseNotesItem, RunnerInfo, RunnerUpdateItem, TransitionEventName } from '@corral/contracts'
import { runnerItemId, runnerUpdateProblem } from '@corral/contracts/client'
import { ApiFailure } from './errors.ts'
import type { EventBus } from './events.ts'
import { readAudit, type AuditView } from './audit.ts'
import { deliveryEventText } from './deliveries.ts'
import { deliveryInboxItems } from './inbox-deliveries.ts'
import { fileArtifacts, isNew, workNotes } from './inbox-changes.ts'
import type { ActionableInboxItem, Comment, Evidence, Inbox, InboxItem, InboxReadInput, TaskInboxItem, TaskInboxItemType } from '@corral/contracts'
import { arrivalKey, storedMessages, withMessages, type PreparedItem } from './inbox-message.ts'
import { actorLabel, designPreviewUrl, humanCheckTally, INBOX_TASK_STATUSES, isUuid, richBlocksToText, richTextToPlainText, shortSha, statusWords, STOPPED_TASK_STATUSES, taskRef, type CriterionVerdict, type TaskStatus } from '@corral/core'
import { schema, type Executor } from '@corral/db'
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { shownActors, type AuditRow } from './actor-names.ts'
import { isFindingsComment } from './outcome-text.ts'
import { projectTag } from './projects.ts'
import { pullRequestUrl } from './github.ts'
import type { ReinsLink, TriageState } from '@corral/contracts/app-links'
import { findPmAgent } from './pm-agent.ts'
import type { RunnerHub } from './runner-hub.ts'
import { listEvidenceFor } from './runs.ts'
import { idleStop, idleStopFilter, REPETITION_REASON, stopOf } from './retry-recovery.ts'
import { listCommentsFor } from './comments.ts'

const { agents, conversations, deployments, pmMessages, auditLog, inboxReads, projects, reviews, runs, tasks, deliveries } = schema

// The most Activity and Resolved items listed
const INBOX_LIMIT = 100

// A request for changes, or an answer: a clarify is a resolve with a pinned comment
const HUMAN_ACTIONS: readonly string[] = ['human_request_changes', 'resolve', 'release_stop'] satisfies readonly TransitionEventName[]
// The human's own transitions, listed as Resolved
const RESOLVING_ACTIONS: readonly string[] = ['resolve', 'release_stop', 'human_approve', 'human_request_changes', 'send_back'] satisfies readonly TransitionEventName[]
const ACTIVITY_EVENTS: readonly string[] = ['pr_opened', 'pr_updated', 'pr_rebased', 'commit_submitted', 'integrated', 'findings_reported', 'design_submitted', 'changes_requested', 'merged', 'ci_failed', 'base_conflict', 'head_moved'] satisfies readonly TransitionEventName[]

export async function updatePmMessage(db: Executor, events: EventBus, id: string, dismiss = false): Promise<void> {
  if (!isUuid(id)) throw new ApiFailure(404, { code: 'not_found' })
  const [row] = await db.update(pmMessages).set({
    readAt: sql`coalesce(${pmMessages.readAt}, now())`,
    ...(dismiss && { dismissedAt: sql`coalesce(${pmMessages.dismissedAt}, now())` })
  }).where(eq(pmMessages.id, id)).returning({ id: pmMessages.id })
  if (!row) throw new ApiFailure(404, { code: 'not_found' })
  events.publish(dismiss ? { type: 'pm_message.updated', id } : { type: 'inbox.read', itemType: 'pm_message', id })
}

// Needs you holds decisions and explicit PM messages. Bound only history,
// so an unread or read message stays listed until the human dismisses it.
export async function loadInbox(db: Executor, runner: Pick<RunnerHub, 'status'>, reins: Pick<ReinsLink, 'triage'>): Promise<Inbox> {
  const [taskItems, deliveryItems, pm, messages, recent, reads, entries, rawDeliveryEntries, rawPmCalls] = await Promise.all([
    taskMessageItems(db, reins),
    deliveryInboxItems(db),
    findPmAgent(db),
    db.select({ message: pmMessages, project: projectColumns }).from(pmMessages)
      .leftJoin(projects, eq(projects.id, pmMessages.projectId))
      .where(or(isNull(pmMessages.dismissedAt), inArray(pmMessages.id,
        db.select({ id: pmMessages.id }).from(pmMessages).where(isNotNull(pmMessages.dismissedAt))
          .orderBy(desc(pmMessages.dismissedAt), desc(pmMessages.id)).limit(INBOX_LIMIT)))),
    db.select({ deployment: deployments, project: projectColumns }).from(deployments)
      .innerJoin(projects, eq(projects.id, deployments.projectId))
      .orderBy(desc(deployments.createdAt), desc(deployments.id)).limit(20),
    db.select().from(inboxReads),
    db.select({
      entry: { id: auditLog.id, actor: auditLog.actor, action: auditLog.action, detail: auditLog.detail, createdAt: auditLog.createdAt },
      task: { id: tasks.id, number: tasks.number, title: tasks.title, type: tasks.type, prUrl: tasks.prUrl, prNumber: tasks.prNumber },
      project: projectColumns
    }).from(auditLog)
      .innerJoin(tasks, eq(tasks.id, auditLog.taskId))
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(inArray(auditLog.action, ['task.transition', 'review.recorded', 'rebase.verified', 'task.deleted']))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(INBOX_LIMIT * 3),
    db.select({ id: auditLog.id, actor: auditLog.actor, detail: auditLog.detail, createdAt: auditLog.createdAt }).from(auditLog)
      .where(eq(auditLog.action, 'delivery.pr')).orderBy(desc(auditLog.createdAt), desc(auditLog.id)).limit(INBOX_LIMIT),
    // Read PM calls independently of tasks: deleting a Backlog task removes its
    // row, but its PM attribution and conversation must survive. Removing a
    // project clears the entry's project, so that join is a left join.
    db.select({
      entry: { id: auditLog.id, actor: auditLog.actor, action: auditLog.action, detail: auditLog.detail, createdAt: auditLog.createdAt },
      project: projectColumns
    }).from(auditLog)
      .leftJoin(projects, eq(projects.id, auditLog.projectId))
      .where(inArray(auditLog.action, [...PM_ACTIVITY]))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id)).limit(INBOX_LIMIT)
  ])
  const parentIds = [...new Set(rawDeliveryEntries.flatMap((e) => {
    const id = (e.detail as AuditDetails['delivery.pr']).parentId
    return typeof id === 'string' && isUuid(id) ? [id] : []
  }))]
  const pmSessionIds = [...new Set(rawPmCalls.flatMap(({ entry }) => {
    const id = (entry.detail as AuditDetails[typeof PM_ACTIVITY[number]]).sessionId
    return typeof id === 'string' && isUuid(id) ? [id] : []
  }))]
  const pmTargetIds = [...new Set(rawPmCalls.flatMap(({ entry }) => {
    const id = (entry.detail as AuditDetails[typeof PM_ACTIVITY[number]]).targetId
    return typeof id === 'string' && isUuid(id) ? [id] : []
  }))]
  const [deliveryRows, pmSessions, pmTasks] = await Promise.all([
    parentIds.length > 0
      ? db.select({
          delivery: { id: deliveries.id, title: deliveries.title, prNumber: deliveries.prNumber },
          project: { ...projectColumns, repository: projects.repository }
        }).from(deliveries).innerJoin(projects, eq(projects.id, deliveries.projectId)).where(inArray(deliveries.id, parentIds))
      : [],
    pmSessionIds.length > 0
      ? db.select({ id: conversations.id, projectId: conversations.projectId }).from(conversations).where(inArray(conversations.id, pmSessionIds))
      : [],
    pmTargetIds.length > 0
      ? db.select({ id: tasks.id, projectId: tasks.projectId, number: tasks.number }).from(tasks).where(and(inArray(tasks.id, pmTargetIds), isNull(tasks.deletedAt)))
      : []
  ])
  const deliveryById = new Map(deliveryRows.map(r => [r.delivery.id, r]))
  const deliveryEvents = rawDeliveryEntries.flatMap((entry) => {
    const id = (entry.detail as AuditDetails['delivery.pr']).parentId
    const found = typeof id === 'string' ? deliveryById.get(id) : undefined
    return found ? [{ entry, delivery: found.delivery, project: found.project }] : []
  })
  const sessionById = new Map(pmSessions.map(s => [s.id, s]))
  const pmTaskById = new Map(pmTasks.map(t => [t.id, t]))
  const sent: PmMessageItem[] = messages.map(({ message: m, project }) => ({
    id: m.id, type: 'pm_message', project: project ? projectTag(project) : null, sessionId: m.sessionId,
    subject: m.title, preview: m.body.slice(0, 200), body: m.body, sender: { name: pm?.name ?? 'PM', role: 'pm' },
    at: (m.dismissedAt ?? m.createdAt).toISOString(), unread: !m.readAt, taskId: null, taskRef: null, prUrl: null,
    resolution: m.dismissedAt ? 'You dismissed this message' : null
  }))
  const releases: ReleaseNotesItem[] = recent.map(({ deployment: d, project }) => ({
    id: d.id, type: 'release_notes', deploymentId: d.id, project: projectTag(project),
    subject: 'Release notes', preview: d.notesStatus === 'pending' ? 'Writing release notes…' : d.notes ?? '',
    sender: { name: pm?.name ?? 'PM', role: 'pm' }, at: d.createdAt.toISOString(),
    fromSha: d.fromSha ? shortSha(d.fromSha) : null, toSha: shortSha(d.toSha), notes: d.notes,
    notesStatus: d.notesStatus, unread: !d.readAt, taskId: null, taskRef: null, prUrl: null,
    resolution: d.dismissedAt ? 'You dismissed these release notes' : null
  }))
  // One list, newest first by when each item began waiting (D11)
  const needsYou = ([...sent.filter(m => !m.resolution), ...taskItems, ...deliveryItems, ...runnerUpdateItems(runner.status().runners)] as ActionableInboxItem[]).sort((a, b) => b.at.localeCompare(a.at))

  const senderOf = await actorSenders(db, [...entries.map(r => r.entry), ...deliveryEvents.map(r => ({ ...r.entry, action: 'delivery.pr' }))])

  // Undismissed release notes are informational: Activity, until dismissed
  const activity: Inbox['activity'] = releases.filter(d => !d.resolution)
  const resolved: Inbox['resolved'] = []
  for (const { entry, task, project } of entries) {
    const detail = readAudit(entry.detail)
    const { event } = detail
    const base = { id: String(entry.id), project: projectTag(project), taskId: task.id, taskRef: taskRef(project.prefix, task.number), subject: task.title, prUrl: task.prUrl, at: entry.createdAt.toISOString() }
    if (entry.actor.kind === 'human' && !entry.actor.viaPm && (entry.action === 'task.deleted' || RESOLVING_ACTIONS.includes(event ?? ''))) {
      const resolution = resolutionText(entry.action, detail, task.type)
      resolved.push({ ...base, type: 'activity', preview: resolution, body: resolution, sender: { name: 'You', role: 'system' }, resolution, unread: false })
    }
    if (entry.action === 'review.recorded' || entry.action === 'rebase.verified' || (entry.action === 'task.transition' && (ACTIVITY_EVENTS.includes(event ?? '') || (event === 'human_approve' && task.type === 'design')))) {
      const text = activityText(entry.action, event, detail, task.prNumber, task.type)
      activity.push({ ...base, type: 'activity', preview: text, body: text, sender: senderOf(entry), resolution: null, unread: true })
    }
    if (activity.length >= INBOX_LIMIT + releases.length && resolved.length >= INBOX_LIMIT) break
  }
  for (const { entry, delivery, project } of deliveryEvents) {
    const detail = readAudit(entry.detail)
    const body = deliveryEventText(detail)
    const item: DeliveryActivityItem = { id: `delivery-${entry.id}`, type: 'delivery_activity', event: detail.event ?? '', parentId: delivery.id, project: projectTag(project), taskId: null, taskRef: null, subject: delivery.title, preview: body, body, sender: senderOf({ ...entry, action: 'delivery.pr' }), at: entry.createdAt.toISOString(), prUrl: delivery.prNumber ? pullRequestUrl(project.repository, delivery.prNumber) : null, resolution: entry.actor.kind === 'human' ? body : null, unread: entry.actor.kind !== 'human' }
    if (entry.actor.kind === 'human') resolved.push(item)
    else activity.push(item)
  }
  for (const { entry, project } of rawPmCalls) {
    const detail = entry.detail as AuditDetails[typeof PM_ACTIVITY[number]]
    const session = typeof detail.sessionId === 'string' ? sessionById.get(detail.sessionId) : undefined
    const foundTask = typeof detail.targetId === 'string' ? pmTaskById.get(detail.targetId) : undefined
    const task = project && foundTask && foundTask.projectId === project.id ? foundTask : undefined
    const text = pmActivityText(entry.action, detail.summary ?? 'A PM action')
    // An agent outside Corral reads under its MCP token's name, in no conversation (D37)
    const outside = entry.actor.kind === 'external' ? entry.actor : null
    const sender = outside ? { name: outside.tokenName, role: 'system' as const } : { name: pm?.name ?? 'PM', role: 'pm' as const }
    const base = { id: `pm-${entry.id}`, type: 'activity' as const, subject: text, preview: text, body: session ? `${text}. [PM conversation](/chat/${session.id})` : `${text}.`, sender, at: entry.createdAt.toISOString(), prUrl: null, resolution: null, unread: true }
    const tag = project ? projectTag(project) : { id: '', slug: '', name: outside || (session && session.projectId === null) ? 'Global' : 'Removed project', thumbnailColor: null, thumbnailUrl: null }
    if (project && task && (detail.input as { taskRef?: string } | undefined)?.taskRef) activity.push({ ...base, project: tag, taskId: task.id, taskRef: taskRef(project.prefix, task.number) })
    else activity.push({ ...base, project: tag, taskId: null, taskRef: null })
  }
  resolved.push(...sent.filter(m => m.resolution), ...releases.filter(d => d.resolution))
  activity.sort((a, b) => b.at.localeCompare(a.at))
  resolved.sort((a, b) => b.at.localeCompare(a.at))
  const readAt = new Map(reads.map(r => [r.key, r.readAt.toISOString()]))
  const withRead = <T extends InboxItem>(item: T): T => OWN_READ_STATE.has(item.type) || !item.unread ? item : { ...item, unread: !isRead(readAt.get(inboxReadKey(item)), item.at) }
  return { needsYou: needsYou.map(withRead).map(plainPreview), activity: activity.slice(0, INBOX_LIMIT).map(withRead).map(plainPreview), resolved: resolved.slice(0, INBOX_LIMIT).map(plainPreview), count: needsYou.length }
}

// A preview is one line of text: charts, diagrams and media in agent
// markdown become stand-ins such as "[chart: Lead time]" (D39)
function plainPreview<T extends { preview: string }>(item: T): T {
  const preview = richBlocksToText(item.preview)
  return preview === item.preview ? item : { ...item, preview }
}

// Items with their own read routes
const OWN_READ_STATE = new Set<InboxItem['type']>(['pm_message', 'release_notes'])

const inboxReadKey = (item: Pick<InboxItem, 'type' | 'id'>) => `${item.type}:${item.id}`

// Read when opened at or after it arrived. A task re-entering a status, or a
// runner reconnecting, arrives again and is unread until opened again.
const isRead = (readAt: string | undefined, at: string) => readAt !== undefined && readAt >= at

// The human opened an item (POST /inbox/read)
export async function markInboxRead(db: Executor, item: InboxReadInput): Promise<void> {
  await db.insert(inboxReads).values({ key: inboxReadKey(item) })
    .onConflictDoUpdate({ target: inboxReads.key, set: { readAt: sql`now()` } })
}

// Runners live in memory, not the database, so the route adds these. Dated by
// the connection, which is when this runner last had the chance to be current.
export function runnerUpdateItems(runners: RunnerInfo[], now = Date.now()): RunnerUpdateItem[] {
  return runners.flatMap((runner) => {
    const problem = runnerUpdateProblem(runner, now)
    if (!problem) return []
    return [{
      id: runnerItemId(runner.id), type: 'runner_update', project: null, runnerId: runner.id, online: runner.online,
      commit: runner.commit, serverCommit: runner.serverCommit, subject: `${runner.name} can't update`,
      preview: problem.slice(0, 200), body: problem, sender: { name: 'Corral', role: 'system' }, at: runner.connectedAt,
      taskId: null, taskRef: null, prUrl: null, resolution: null, unread: true
    }]
  })
}

// Every status an Inbox task can have: a listed one, or a stopped task's
export const INBOX_CANDIDATE_STATUSES: readonly TaskStatus[] = [...INBOX_TASK_STATUSES, ...STOPPED_TASK_STATUSES]

function openTaskFilter(taskId?: string) {
  return and(or(inArray(tasks.status, [...INBOX_TASK_STATUSES]), idleStopFilter()), isNull(tasks.deletedAt), taskId ? eq(tasks.id, taskId) : undefined)
}

type OpenTask = typeof tasks.$inferSelect
type TransitionEntry = NonNullable<ReturnType<Awaited<ReturnType<typeof taskTransitions>>['get']>>[number]

async function taskTransitions(db: Executor, taskIds: string[]) {
  const rows = taskIds.length > 0
    ? await db.select({ id: auditLog.id, taskId: auditLog.taskId, actor: auditLog.actor, detail: auditLog.detail, createdAt: auditLog.createdAt }).from(auditLog)
        .where(and(inArray(auditLog.taskId, taskIds), eq(auditLog.action, 'task.transition')))
        .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    : []
  return Map.groupBy(rows, r => r.taskId!)
}

// The tasks waiting on the human, each with its transition history, newest
// first, and when and how it arrived. The item arrived when the task entered
// its status: updates that keep the status (a PR head moving, an edit) don't
// move it.
// Where each stop's triage stands, from Reins (D36). Unreachable, none is
// known: the stops show as waiting on the human rather than vanishing.
async function triageStates(reins: Pick<ReinsLink, 'triage'>, ids: string[]): Promise<Map<string, TriageState>> {
  if (ids.length === 0) return new Map()
  const states = await reins.triage(ids).catch((error: unknown) => {
    console.error('Reading recovery triage from Reins failed', error)
    return []
  })
  return new Map(states.map(state => [state.id, state]))
}

async function openTasks(db: Executor, reins: Pick<ReinsLink, 'triage'>, taskId?: string) {
  const candidates = await db.select({ task: tasks, project: projects }).from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(openTaskFilter(taskId))
  const recoveryIds = [...new Set(candidates.flatMap(({ task }) => stopOf(task)?.sessionId ?? []))]
  const recovery = await triageStates(reins, recoveryIds)
  // A triage turn with no runner may never start while Juno is paused or no runner can take it
  const triage = (sessionId: string | null | undefined) => sessionId ? recovery.get(sessionId)?.triage ?? null : null
  const open = candidates.filter(({ task }) => {
    const sessionId = stopOf(task)?.sessionId
    // No PM has it yet, and there may never be one
    if (!sessionId) return true
    const state = recovery.get(sessionId)
    return !state || state.closed || !state.triage?.placed
  })
  const histories = await taskTransitions(db, open.map(o => o.task.id))
  // No status change marks a stop's arrival: it arrived when its last run ended.
  const stopRuns = open.flatMap(o => idleStop(o.task) ? stopOf(o.task)!.runId ?? [] : [])
  const stoppedAt = new Map(stopRuns.length ? (await db.select({ id: runs.id, endedAt: runs.endedAt }).from(runs).where(inArray(runs.id, stopRuns))).map(r => [r.id, r.endedAt]) : [])
  return open.map(({ task, project }) => {
    const stop = stopOf(task)
    const history = histories.get(task.id) ?? []
    const arrivals = history.filter((e) => {
      const { from, to } = e.detail as { from?: unknown, to?: unknown }
      return to === task.status && from !== task.status
    })
    const entered = arrivals[0]
    // A Blocked task whose reason came from the agent's own report is a question
    const stuck = task.status === 'blocked' && readAudit(entered?.detail).event === 'stuck'
    const idle = idleStop(task)
    const type: TaskInboxItemType = task.status === 'human_review' ? 'human_review' : task.status === 'failed' ? 'failed' : idle ? 'stopped' : stuck ? 'question' : 'blocked'
    const at = ((idle ? stoppedAt.get(stop!.runId ?? '') : entered?.createdAt) ?? task.updatedAt).toISOString()
    const arrival = arrivalKey({ id: task.id, type, at }, arrivals)
    // The post-triage decision needs fresh findings, not a pre-triage summary.
    const triaged = stop?.sessionId && triage(stop.sessionId)?.placed !== false
    // Triage began when its conversation did
    const triageStart = stop?.sessionId ? recovery.get(stop.sessionId)?.createdAt ?? null : null
    // A stop arrived with no status change, so no entry brought it here
    return { task, project, history, entered: idle ? undefined : entered, type, at, triageStart, arrival: triaged ? `${arrival}:recovery-${stop.sessionId}` : arrival }
  })
}

type Open = Awaited<ReturnType<typeof openTasks>>[number]

async function taskMessageItems(db: Executor, reins: Pick<ReinsLink, 'triage'>, taskId?: string): Promise<TaskInboxItem[]> {
  return withMessages(db, await prepareTaskItems(db, await openTasks(db, reins, taskId)))
}

// The arrivals that have no message yet, for InboxMessages. Tasks already
// claimed cost two queries and skip building their items.
export async function unclaimedTaskItems(db: Executor, reins: Pick<ReinsLink, 'triage'>, taskId?: string): Promise<PreparedItem<TaskInboxItem>[]> {
  const open = await openTasks(db, reins, taskId)
  const stored = await storedMessages(db, open.map(o => o.arrival))
  return prepareTaskItems(db, open.filter(o => !stored.has(o.arrival)))
}

async function prepareTaskItems(db: Executor, open: Open[]): Promise<PreparedItem<TaskInboxItem>[]> {
  if (open.length === 0) return []
  const ids = open.map(o => o.task.id)
  const actions = new Map(open.map(o => [o.task.id, humanAction(o.history)]))
  const inReview = open.filter(o => o.task.status === 'human_review').map(o => o.task)
  const pullRequests = inReview.filter(t => t.type !== 'spike' && t.type !== 'design').map(t => t.id)
  const designs = open.filter(o => o.task.type === 'design').map(o => o.task.id)
  const arrivalRow = (o: Open): AuditRow[] => o.entered ? [{ ...o.entered, action: 'task.transition' }] : []
  const [arrivalSender, lastRuns, evidence, comments, versions, approvals, humanCriteria] = await Promise.all([
    actorSenders(db, open.flatMap(arrivalRow)),
    // The last run on the task is the sender
    db.selectDistinctOn([runs.taskId], { taskId: runs.taskId, name: agents.name, role: agents.role }).from(runs).innerJoin(agents, eq(agents.id, runs.agentId))
      .where(inArray(runs.taskId, ids)).orderBy(runs.taskId, desc(runs.number)),
    listEvidenceFor(db, ids),
    listCommentsFor(db, open.filter(o => stopOf(o.task) || actions.get(o.task.id) || (o.task.status === 'human_review' && o.task.type === 'spike')).map(o => o.task.id)),
    designs.length > 0
      ? db.select({ id: schema.designVersions.id, taskId: schema.designVersions.taskId, version: schema.designVersions.version, status: schema.designVersions.status, createdAt: schema.designVersions.createdAt })
          .from(schema.designVersions).where(inArray(schema.designVersions.taskId, designs)).orderBy(desc(schema.designVersions.version))
      : [],
    pullRequests.length > 0
      ? db.selectDistinctOn([reviews.taskId], { taskId: reviews.taskId, criteria: reviews.criteria }).from(reviews)
          .where(and(inArray(reviews.taskId, pullRequests), eq(reviews.verdict, 'approved'))).orderBy(reviews.taskId, desc(reviews.createdAt))
      : [],
    pullRequests.length > 0
      ? db.select({ id: schema.acceptanceCriteria.id, taskId: schema.acceptanceCriteria.taskId }).from(schema.acceptanceCriteria)
          .where(and(inArray(schema.acceptanceCriteria.taskId, pullRequests), eq(schema.acceptanceCriteria.checkedByHuman, true)))
      : []
  ])
  const senders = new Map(lastRuns.map(r => [r.taskId, { name: r.name, role: r.role }]))
  const versionsOf = Map.groupBy(versions, v => v.taskId)
  const approvalOf = new Map(approvals.map(r => [r.taskId, r]))
  const humanCriteriaOf = Map.groupBy(humanCriteria, c => c.taskId)
  return open.map((o) => {
    const { task, project, type, at, triageStart, arrival } = o
    // The agent whose report brought the task here, as its Activity shows it;
    // otherwise the last agent to work on it
    const reporter = arrivalRow(o).map(arrivalSender).find(s => s.role !== 'system')
    const notes = comments.get(task.id) ?? []
    const taskVersions = versionsOf.get(task.id) ?? []
    // PR reviews get a short note; spikes show their findings. The
    // criteria and evidence sit right under it (design/inbox.md)
    const body = task.status === 'human_review'
      ? humanReviewNote(task, notes, taskVersions, approvalOf.get(task.id), humanCriteriaOf.get(task.id) ?? [])
      : stopOf(task)
        ? recoveryNote(task, notes, triageStart)
        : (task.statusReason ?? '')
    const recoverySessionId = stopOf(task)?.sessionId
    const item: TaskInboxItem = {
      id: task.id,
      ...(recoverySessionId && { recoverySessionId }),
      type,
      project: projectTag(project),
      taskId: task.id,
      taskRef: taskRef(project.prefix, task.number),
      subject: task.title,
      preview: (body || richTextToPlainText(task.description)).slice(0, 200),
      body,
      sender: reporter ?? senders.get(task.id) ?? { name: 'Corral', role: 'system' },
      at,
      prUrl: task.prUrl,
      resolution: null,
      unread: true,
      ...taskChanges(task, actions.get(task.id) ?? null, evidence.get(task.id) ?? [], notes, taskVersions)
    }
    return { item, arrival }
  })
}

// The human's last request for changes or answer, and the entry before it
function humanAction(history: TransitionEntry[]) {
  const index = history.findIndex(e => e.actor.kind === 'human' && HUMAN_ACTIONS.includes(readAudit(e.detail).event ?? ''))
  return index === -1 ? null : { entry: history[index]!, previous: history[index + 1] }
}

// What's new on a task since the human's last action (design/inbox.md)
function taskChanges(task: OpenTask, action: ReturnType<typeof humanAction>, evidence: Evidence[], notes: Comment[], versions: DesignVersionFacts[]): { since: InboxSince | null, newArtifacts: InboxArtifact[] } {
  const at = action?.entry.createdAt.toISOString() ?? null
  const newArtifacts = fileArtifacts(evidence, at)
  const latest = versions[0]
  if (task.type === 'design' && latest && isNew(latest.createdAt.toISOString(), at)) {
    newArtifacts.unshift({ id: latest.id, kind: 'design', name: `Design v${latest.version}`, url: designPreviewUrl(latest.id), taskRef: null, at: latest.createdAt.toISOString() })
  }
  if (!action || !at) return { since: null, newArtifacts }
  // An answer is the pinned comment the human wrote while the task waited for it
  const waitingSince = action.previous?.createdAt.toISOString() ?? ''
  const answer = notes.findLast(c => c.author.kind === 'human' && c.pinned && c.createdAt > waitingSince && c.createdAt <= at)
  const text = readAudit(action.entry.detail).feedback ?? answer?.body ?? null
  return { since: { at, text, notes: workNotes(notes, at), fixTasks: [] }, newArtifacts }
}

interface DesignVersionFacts { id: string, version: number, status: string, createdAt: Date }

// What blocks the task, the PM's findings from this stop, and the decision.
// Only comments since this stop's triage began count, so an earlier stop's
// findings aren't presented as current.
function recoveryNote(task: OpenTask, notes: Comment[], triageStart: string | null): string {
  const session = stopOf(task)!.sessionId
  const findings = session ? notes.findLast(note => note.author.kind === 'agent' && note.author.role === 'pm' && (!triageStart || note.createdAt >= triageStart))?.body : undefined
  return [
    `Blocked: ${task.statusReason ?? REPETITION_REASON}`,
    findings ? `PM findings: ${findings}` : session ? 'PM triage produced no findings.' : 'PM triage hasn’t started.',
    idleStop(task)
      ? 'Decision needed: retry, give the developer new direction, or send this task back to the Backlog. It stays stopped until you choose, reply or the target branch changes.'
      : 'Decision needed: resolve the block and explicitly retry, or leave this task stopped.',
    findings ? 'Recommendation: address the PM findings before authorizing another attempt.' : 'Recommendation: review the failed runs before authorizing another attempt.'
  ].join('\n\n')
}

function humanReviewNote(task: OpenTask, notes: Comment[], versions: DesignVersionFacts[], review: { criteria: Pick<CriterionVerdict, 'criterionId' | 'met'>[] } | undefined, humanCriteria: { id: string }[]): string {
  if (task.type === 'spike') return notes.findLast(c => isFindingsComment(c.body))?.body ?? ''
  if (task.type === 'design') {
    const version = versions.find(v => v.status === 'submitted')
    return `Design${version ? ` v${version.version}` : ''} is ready for your approval. Approving opens a Plan session for the build.`
  }
  const humanChecks = humanCriteria.length
  if (humanChecks > 0) {
    const met = review?.criteria.filter(c => c.met && !humanCriteria.some(h => h.id === c.criterionId)).length ?? 0
    return `Approved, ${humanCheckTally(met, humanChecks)}. These checks need your OK before the task merges.`
  }
  const met = review && review.criteria.length > 0 ? `, ${review.criteria.length === 1 ? '1 criterion' : `all ${review.criteria.length} criteria`} met` : ''
  return `Approved${met}. This task is marked for human review, so it needs your OK before it merges.`
}

const PM_ACTIVITY = ['pm.tool_called', 'pm.action_proposed', 'pm.action_confirmed', 'pm.action_cancelled', 'pm.action_failed'] as const satisfies readonly AuditAction[]

function pmActivityText(action: string, summary: string): string {
  switch (action) {
    case 'pm.action_proposed': return `Proposed: ${summary}`
    case 'pm.action_confirmed': return `${summary}, confirmed by you`
    case 'pm.action_cancelled': return `${summary}, cancelled by you`
    case 'pm.action_failed': return `Could not confirm: ${summary}`
    default: return summary
  }
}

const projectColumns = { id: projects.id, slug: projects.slug, name: projects.name, prefix: projects.prefix, thumbnailColor: projects.thumbnailColor, thumbnailBlob: projects.thumbnailBlob }

// The agent an entry is shown under, or its role label when it can't be found
async function actorSenders(db: Executor, rows: AuditRow[]): Promise<(row: AuditRow) => TaskInboxItem['sender']> {
  const shown = await shownActors(db, rows)
  return (row) => {
    const { actor, agentName } = shown(row)
    if (actor.kind === 'human' && actor.viaPm) return { name: agentName ?? 'PM', role: 'pm' }
    if (actor.kind === 'agent') return { name: agentName ?? actorLabel(actor), role: actor.role }
    return { name: actorLabel(actor), role: 'system' }
  }
}

function activityText(action: string, event: string | null, detail: AuditView, prNumber: number | null, type: string): string {
  const pr = prNumber ? `PR #${prNumber}` : 'the PR'
  if (action === 'rebase.verified') return `Verified the rebase of ${pr} without review`
  const commit = prNumber ? pr : 'the commit'
  if (action === 'review.recorded') {
    // A spike's findings (D19), a design (D20) and a delivery task's commit (D27) are reviewed without a PR
    const reviewed = !prNumber && type === 'design' ? 'the design' : !prNumber && type === 'spike' ? 'the findings' : commit
    return detail.verdict === 'approved' ? `Approved ${reviewed} (${String(detail.met)} of ${String(detail.of)} criteria met)` : `Requested changes on ${reviewed} (${String(detail.met)} of ${String(detail.of)} criteria met)`
  }
  switch (event) {
    case 'human_approve': return 'You approved the design'
    case 'pr_opened': return `Opened ${pr}`
    case 'pr_updated': return `Pushed a revision to ${pr}`
    case 'pr_rebased': return `Rebased ${pr}; on to the reviewer`
    case 'commit_submitted': return 'Submitted a commit; on to the reviewer'
    case 'findings_reported': return 'Reported findings; on to the reviewer'
    case 'design_submitted': return `Submitted design v${String(detail.version)}; on to the reviewer`
    case 'changes_requested': return detail.to === 'blocked' ? 'Changes requested; Blocked for you' : 'Changes requested; back to the developer'
    case 'merged': return `Merged ${pr}`
    case 'integrated': return `Integrated ${shortSha(String(detail.integratedCommitSha))} into the task's branch`
    case 'ci_failed': return `CI failed on ${commit}; back to the developer`
    case 'base_conflict': return prNumber ? `${pr} conflicts with the base branch; back to the developer` : 'The commit conflicts with the task\'s branch; back to the developer'
    case 'head_moved': return prNumber ? `New commits on ${pr}; back to the reviewer` : 'New commits on the task branch; back to the reviewer'
    default: return event ?? action
  }
}

function resolutionText(action: string, { event, to }: AuditView, type: string): string {
  if (action === 'task.deleted') return 'You deleted the task'
  if (event === 'human_approve') {
    if (type === 'spike') return 'You accepted the findings'
    return type === 'design' ? 'You approved the design' : 'You approved the merge'
  }
  if (event === 'human_request_changes') return 'You requested changes'
  if (event === 'release_stop') return to === 'backlog' ? 'You sent the task back to Backlog' : 'You restarted the stopped task'
  if (event === 'send_back') return 'You sent the task back to Backlog'
  if (event === 'resolve') {
    return `You moved the task to ${statusWords(String(to ?? 'a new status'))}`
  }
  return 'Resolved'
}
