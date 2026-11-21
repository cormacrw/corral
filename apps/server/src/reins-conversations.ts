import { toolName } from '@corral/contracts'
import { isDesignPinStale, TASK_STATUS_LABELS, taskRef, type Actor, type TaskStatus } from '@corral/core'
import { schema, type Database } from '@corral/db'
import type { ReinsLink } from '@corral/reins'
import { conversationState, findConversation } from '@corral/reins/state'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { pinStaleness } from './designs.ts'
import { notFound } from './errors.ts'
import type { EventBus } from './events.ts'

const { designVersions, projects, taskDesignPins, tasks } = schema

// The conversations Factory starts in Reins (D36): a design's build and a
// recovery stop's triage. Each has an id Factory derives from what it's about,
// so asking twice (a retry, two passes racing) starts one conversation.

// A UUID (v8, name-based) from a key: the same key, the same conversation
export function conversationId(key: string): string {
  const hex = createHash('sha256').update(`corral-conversation:${key}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${(0x8 | (parseInt(hex[16]!, 16) & 0x3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

// Approving a design version opens a conversation for its build, with the
// human's message (D20). One per version: approving it again opens none.
// Returns the conversation.
export async function startDesignBuild(db: Database, reins: ReinsLink, versionId: string, note: string | undefined, actor: Actor): Promise<string> {
  const [row] = await db.select({ version: designVersions.version, planSessionId: designVersions.planSessionId, task: tasks, project: projects }).from(designVersions)
    .innerJoin(tasks, eq(tasks.id, designVersions.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(eq(designVersions.id, versionId))
  if (!row) throw notFound()
  if (row.planSessionId) return row.planSessionId
  const ref = taskRef(row.project.prefix, row.task.number)
  const stale = await staleBuildTasks(db, row.project.prefix, row.task.id)
  const { id } = await reins.startFor({
    id: conversationId(`design-build:${versionId}`),
    projectId: row.project.id,
    title: `Build: ${row.task.title}`,
    text: designBuildMessage(ref, row.task.title, row.version, note, stale),
    taskRef: ref,
    createdBy: actor
  })
  await db.update(designVersions).set({ planSessionId: id, updatedAt: new Date() })
    .where(and(eq(designVersions.id, versionId), isNull(designVersions.planSessionId)))
  return id
}

// The build tasks still pinned to an older version of the design that
// haven't started (D20): approving a newer version flags them
async function staleBuildTasks(db: Database, prefix: string, designTaskId: string): Promise<{ ref: string, title: string, status: TaskStatus, version: number }[]> {
  const pinned = await db.select({ id: tasks.id, number: tasks.number, title: tasks.title, status: tasks.status, version: designVersions.version })
    .from(taskDesignPins).innerJoin(designVersions, eq(designVersions.id, taskDesignPins.designVersionId)).innerJoin(tasks, eq(tasks.id, taskDesignPins.taskId))
    .where(and(eq(designVersions.taskId, designTaskId), isNull(tasks.deletedAt))).orderBy(asc(tasks.number))
  const { latestApproved, started } = await pinStaleness(db, [designTaskId], pinned.map(p => p.id))
  return pinned
    .filter(p => isDesignPinStale({ version: p.version, latestApproved: latestApproved.get(designTaskId) ?? null }, { status: p.status, started: started.has(p.id) }))
    .map(p => ({ ref: taskRef(prefix, p.number), title: p.title, status: p.status, version: p.version }))
}

// The human's first message in a design's build conversation (D20). A newer
// version also lists the unstarted build tasks pinned to an older one, so
// Juno can propose revisions that repin them.
function designBuildMessage(ref: string, title: string, version: number, note: string | undefined, stale: { ref: string, title: string, status: TaskStatus, version: number }[] = []): string {
  const ask = `I approved design v${version} of ${ref} "${title}". Plan its build: read it with ${toolName('get_design')} (taskRef ${ref}, version ${version}) and propose the build tasks, each pinned to v${version} and the screens it covers.`
  const flagged = stale.length > 0
    ? `These build tasks haven't started and are pinned to an older version, so they're flagged as design changed. Compare their screens with v${version} and propose revisions (include each with its \`ref\`) that repin them to v${version} and update what changed; don't create duplicates of them:\n${stale.map(t => `- ${t.ref} "${t.title}" (${TASK_STATUS_LABELS[t.status]}): pinned to v${t.version}, design changed: v${t.version} → v${version}`).join('\n')}`
    : ''
  return [ask, flagged, note ? `Approval note: ${note}` : ''].filter(Boolean).join('\n\n')
}

// A conversation's state changed with Factory's data (a plan discarded): the
// web hears it on Factory's stream, where it listens for Reins' events too
export async function publishConversation(db: Database, events: EventBus, conversationId: string): Promise<void> {
  const row = await findConversation(db, conversationId).catch(() => null)
  if (row) events.publish({ type: 'plan.session', session: (await conversationState(db, row)).session })
}
