import { toWireReviewMode } from '@corral/contracts'
import { approvedPlanSummary, markdownToRichText, richBlockIssues, richTextToMarkdown, taskRef, type Actor } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { agentActivity, UnknownAgent } from './agent-activity.ts'
import { getAttachment, getDesign } from './agent-files.ts'
import { createMediaAttachment, listTaskAttachments } from './attachments.ts'
import type { BlobStore } from './blob-store.ts'
import type { Commands } from './commands.ts'
import { ApiFailure, ToolError } from './errors.ts'
import { parentFacts } from './parents.ts'
import type { PlanProposals } from './plan-proposals.ts'
import { inConversation, type PmToolHandlers } from './pm-tools.ts'
import { findTaskByRef } from './task-rows.ts'
import { loadTask } from './task-views.ts'

// The PM's board tools (flows.md §1): reading the board, commenting,
// questions and plans. None of them approve, merge or change status.

const { agents, comments, epicDependencies, epics, messages, plans, runs, taskDependencies, tasks } = schema

interface PmBoardToolsDeps {
  db: Database
  blobs: BlobStore
  // Corral's one human, whose approval Juno carries out (D1)
  owner: Actor
  proposals: Pick<PlanProposals, 'propose' | 'approve'>
  commands: Pick<Commands, 'addComment' | 'createTask'>
}

type BoardTool = 'list_tasks' | 'get_task' | 'add_comment' | 'get_run_outcomes' | 'get_agent_activity' | 'propose_plan' | 'approve_plan' | 'flag_stale_docs'
  | 'get_attachment' | 'get_design' | 'upload_media'

export function pmBoardTools(deps: PmBoardToolsDeps): Pick<PmToolHandlers, BoardTool> {
  const { db, blobs, proposals, commands } = deps
  return {
    list_tasks: {
      async run({ input: { status, epic, parent, query, includeMerged }, project }) {
        const statuses = status === undefined ? [] : [status].flat()
        const [rows, deps, epicRows, epicDeps] = await Promise.all([
          db.select({ id: tasks.id, number: tasks.number, title: tasks.title, status: tasks.status, type: tasks.type, priority: tasks.priority, epicId: tasks.epicId, humanReview: tasks.humanReview, statusReason: tasks.statusReason, prUrl: tasks.prUrl }).from(tasks)
            .where(and(
              eq(tasks.projectId, project.id),
              isNull(tasks.deletedAt),
              statuses.length > 0 ? inArray(tasks.status, statuses) : includeMerged ? undefined : ne(tasks.status, 'merged')
            ))
            .orderBy(asc(tasks.number)),
          db.select({ taskId: taskDependencies.taskId, number: tasks.number }).from(taskDependencies)
            .innerJoin(tasks, eq(tasks.id, taskDependencies.dependsOnId))
            .where(eq(tasks.projectId, project.id)),
          db.select().from(epics).where(eq(epics.projectId, project.id)),
          db.select().from(epicDependencies).innerJoin(epics, eq(epics.id, epicDependencies.epicId)).where(eq(epics.projectId, project.id))
        ])
        const parentTaskIds = epicRows.flatMap(e => e.taskId ? [e.taskId] : [])
        const [facts, parentTaskRows] = await Promise.all([
          parentFacts(db, project, rows),
          parentTaskIds.length > 0
            ? db.select({ id: tasks.id, number: tasks.number, status: tasks.status }).from(tasks).where(and(inArray(tasks.id, parentTaskIds), isNull(tasks.deletedAt)))
            : []
        ])
        const parentTaskById = new Map(parentTaskRows.map(t => [t.id, t]))
        const depsByTask = Map.groupBy(deps, d => d.taskId)
        const epicDepsByEpic = Map.groupBy(epicDeps, d => d.epic_dependencies.epicId)
        const needle = query?.toLowerCase()
        const parentOf = (t: { epicId: string | null }) => t.epicId ? facts.parents.get(t.epicId) ?? null : null
        const matches = rows
          .map(t => ({ ...t, ref: taskRef(project.prefix, t.number) }))
          // In memory: an epic id that isn't a UUID finds nothing here, where Postgres would reject it
          .filter(t => (!epic || t.epicId === epic) && (!parent || parentOf(t)?.ref === parent.toUpperCase()) && (!needle || t.ref.toLowerCase().includes(needle) || t.title.toLowerCase().includes(needle)))
          .filter(t => !facts.rollups.get(t.id)?.drafting)
        return {
          result: {
            project: { name: project.name, prefix: project.prefix, defaultBranch: project.defaultBranch, epicReviewModeDefault: project.epicReviewModeDefault },
            epics: epicRows.map(e => ({ id: e.id, title: e.title, reviewMode: e.reviewMode, dependsOn: (epicDepsByEpic.get(e.id) ?? []).map(d => d.epic_dependencies.dependsOnEpicId) })),
            // `epics` and `epicId` are for runners from before D31
            parents: epicRows.flatMap((e) => {
              const parentTask = e.taskId ? parentTaskById.get(e.taskId) : undefined
              if (!parentTask || parentTask.status !== 'parent') return []
              return [{ parentId: e.id, ref: taskRef(project.prefix, parentTask.number), title: e.title, reviewMode: toWireReviewMode(e.reviewMode), dependsOn: (epicDepsByEpic.get(e.id) ?? []).map(d => d.epic_dependencies.dependsOnEpicId) }]
            }),
            tasks: matches.map(t => ({
              ref: t.ref,
              title: t.title,
              status: t.status,
              type: t.type,
              priority: t.priority,
              epicId: t.epicId,
              ...(t.epicId && { parentId: t.epicId }),
              ...(t.humanReview && { humanReview: true }),
              ...(t.statusReason && { statusReason: t.statusReason }),
              ...(t.prUrl && { pr: t.prUrl }),
              dependsOn: (depsByTask.get(t.id) ?? []).map(d => taskRef(project.prefix, d.number)),
              ...(parentOf(t) && { parent: parentOf(t)!.ref }),
              ...(facts.rollups.has(t.id) && { stage: facts.rollups.get(t.id)!.stage, subTasks: { done: facts.rollups.get(t.id)!.done, total: facts.rollups.get(t.id)!.total } })
            }))
          }
        }
      }
    },

    get_task: {
      async run({ input: { taskRef: ref }, project }) {
        const task = await loadTask(db, (await findTaskByRef(db, project, ref)).id)
        const notes = await db.select().from(comments).where(eq(comments.taskId, task.id)).orderBy(asc(comments.createdAt))
        const [epic] = task.epicId ? await db.select({ id: epics.id, title: epics.title }).from(epics).where(eq(epics.id, task.epicId)) : []
        return {
          result: {
            ...task,
            description: richTextToMarkdown(task.description),
            implementationPlan: richTextToMarkdown(task.implementationPlan),
            epic: epic ?? null,
            comments: notes.map(c => ({ author: c.author.kind, body: c.body, pinned: c.pinned, at: c.createdAt.toISOString() })),
            attachments: await listTaskAttachments(db, project.id, task, notes.map(c => ({ author: c.author.kind, body: c.body, createdAt: c.createdAt })))
          }
        }
      }
    },

    add_comment: {
      async run({ input: { taskRef: ref, body }, project, actor }) {
        const issues = richBlockIssues(body)
        if (issues.length > 0) throw new ToolError(`Not posted. ${issues.join('. ')}.`)
        await commands.addComment((await findTaskByRef(db, project, ref)).id, { body, pinned: false }, actor)
        return { result: { ok: true } }
      }
    },

    get_run_outcomes: {
      async run({ input: { taskRef: ref }, project }) {
        const task = await findTaskByRef(db, project, ref)
        const rows = await db.select({ run: runs, agent: agents.name }).from(runs).innerJoin(agents, eq(agents.id, runs.agentId))
          .where(eq(runs.taskId, task.id)).orderBy(desc(runs.number)).limit(20)
        return {
          result: rows.map(({ run, agent }) => ({
            number: run.number, agent, role: run.role, state: run.state, outcome: run.outcome, summary: run.summary, error: run.error,
            startedAt: run.startedAt?.toISOString() ?? null, endedAt: run.endedAt?.toISOString() ?? null
          }))
        }
      }
    },

    get_agent_activity: {
      async run({ input: { agent } }) {
        const result = await agentActivity(db, agent).catch((error: unknown) => {
          throw error instanceof UnknownAgent ? new ToolError(error.message) : error
        })
        return { result }
      }
    },

    propose_plan: {
      async run({ input, project, conversation, runId, actor }) {
        return { result: await proposals.propose(inConversation(conversation), project, runId, input, actor) }
      }
    },

    // The human's approval, given in chat and carried out by Juno. It's
    // recorded as the human's, via this turn, and only counts if they wrote
    // after the plan was proposed: Juno can't approve a plan unseen. Reins'
    // messages say who wrote last (one database, D35); Corral's one human is
    // whose approval it is (D1).
    approve_plan: {
      async run({ input: { to }, conversation, runId }) {
        const { id: sessionId } = inConversation(conversation)
        const [latest] = await db.select().from(plans).where(eq(plans.sessionId, sessionId)).orderBy(desc(plans.version)).limit(1)
        if (!latest || latest.status !== 'proposed') throw new ToolError('There is no plan waiting for approval in this conversation.')
        const [said] = await db.select({ role: messages.role, createdAt: messages.createdAt }).from(messages)
          .where(and(eq(messages.sessionId, sessionId), inArray(messages.role, ['human', 'thread']), eq(messages.kind, 'message')))
          .orderBy(desc(messages.createdAt)).limit(1)
        if (!said || said.role !== 'human' || said.createdAt < latest.createdAt) {
          throw new ToolError('Not approved. The human hasn\'t replied since this plan was proposed; only approve when their latest message asks you to.')
        }
        const approved = await proposals.approve(latest.id, deps.owner, to, runId ? { runId } : null).catch((error: unknown) => {
          if (error instanceof ApiFailure && error.body.code === 'plan_not_approvable') {
            throw new ToolError(`The plan was not approved and nothing was changed: ${error.body.problems.map(p => p.message).join(' ')} Tell the human, and propose a new version without these revisions.`)
          }
          throw error
        })
        return { result: { ok: true, message: `Plan v${approved.version} approved for the human: ${approvedPlanSummary(approved.tasks)}. Tell them it's done.` } }
      }
    },

    flag_stale_docs: {
      async run({ input: { title, description }, project, actor }) {
        const task = await commands.createTask(project, {
          title,
          type: 'task',
          description: markdownToRichText(description),
          acceptanceCriteria: ['The documentation matches the code it describes']
        }, actor)
        return { result: { ok: true, taskRef: task.ref } }
      }
    },

    get_attachment: {
      async run({ input: { attachmentId }, project }) {
        return { result: await getAttachment(db, blobs, project.id, attachmentId) }
      }
    },

    // An image or video for Juno to show in what it writes (D39)
    upload_media: {
      async run({ input: { file, name }, project, actor }) {
        return { result: await createMediaAttachment(db, blobs, project.id, file, name, actor) }
      }
    },

    get_design: {
      async run({ input: { taskRef: ref, version }, project }) {
        return { result: await getDesign(db, blobs, project, ref, version) }
      }
    }
  }
}
