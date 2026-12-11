import { toolName } from '@corral/contracts'
import { SERVER_ACTOR, taskRef } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import type { EventBus } from './events.ts'
import type { GitHubClient } from './github.ts'
import type { ReinsLink } from '@corral/contracts/app-links'
import { conversationId } from './reins-conversations.ts'
import { Backoff } from './retries.ts'
import { endStop, humanInputs, REPETITION_REASON, startTriage } from './retry-recovery.ts'
import { taskBase } from './task-base.ts'
import { addComment } from './comments.ts'
import { loadTask } from './task-views.ts'
import { lockLiveTask } from './task-rows.ts'

const { projects, tasks } = schema

function triagePrompt(ref: string, reason: string): string {
  return `Automatic recovery for ${ref} stopped: ${reason}. This is its one PM triage turn for this stop. Read ${toolName('get_task')}, ${toolName('list_runs')} and ${toolName('get_run')} for its failures, then inspect the relevant code and project docs. Resolve implementation problems yourself: propose concrete follow-up work with ${toolName('propose_plan')} or leave actionable findings with ${toolName('add_comment')} on ${ref}. Do not ask the human to debug or decide implementation details. Do not approve a plan, reset counters, or restart unchanged work. Only ${toolName('ask_question')} if requirements, authority or a recovery decision genuinely require the human. State what is blocked, what recovery was tried and why it stopped, the decision needed, and a recommendation (or why none is safe). Keep the recommendation in ${toolName('ask_question')}'s recommendation field. Leave a comment on ${ref} linking your findings or proposal. For a recovery question, set retryOptions to only the exact answer choices (or recommendation) that authorize retrying or continuing work. Never include leaving stopped, refusal, or clarification in retryOptions. Human plan approval still applies.`
}

interface RecoveryPassDeps {
  db: Database
  events: EventBus
  github: GitHubClient
  runner: { readonly online: boolean }
  now(): Date
  // Where triage runs: a conversation with Juno (D36)
  reins: Pick<ReinsLink, 'startFor'>
}

// The scheduler's recovery step: releases stops whose inputs changed, and
// starts each remaining stop's one triage conversation in Reins (D11, D36).
// Durable stop episodes survive restarts; the conversation's id, derived from
// the stop, and the task lock make it exactly once even when passes race.
export class RecoveryPass {
  #d: RecoveryPassDeps
  // How often a stop's target branch is read
  #targetPoll: Backoff

  constructor(deps: RecoveryPassDeps) {
    this.#d = deps
    this.#targetPoll = new Backoff(60_000, 5 * 60_000, deps.now)
  }

  async run(): Promise<void> {
    const { db, events } = this.#d
    // New stop markers only: deploying must not replay historical Failed tasks.
    const stopped = await db.select({ task: tasks, project: projects }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(isNull(tasks.deletedAt), isNotNull(tasks.retryStop)))
    if (stopped.length === 0) return
    const latestHuman = await humanInputs(db, stopped.map(s => s.task.id))
    for (const { task, project } of stopped) {
      const stop = task.retryStop!
      // Whether or not triage was queued: with no PM a stop must still release.
      const human = latestHuman.get(task.id) ?? ':'
      let target: string | null = null
      if (human === stop.human && this.#d.runner.online && !stop.capped && task.status !== 'blocked' && stop.target && this.#targetPoll.due(task.id)) {
        this.#targetPoll.later(task.id)
        try {
          target = await this.#d.github.branchHead(project.repository, await taskBase(db, task, project))
        } catch { /* An unavailable target is not evidence of change. */ }
      }
      if (!stop.capped && task.status !== 'blocked' && (human !== stop.human || (target && target !== stop.target))) {
        const released = await db.transaction(async (tx) => {
          const locked = await lockLiveTask(tx, task.id)
          if (!locked || locked.task.retryStop?.runId !== stop.runId || locked.task.leaseRunId) return false
          await endStop(tx, task.id)
          return true
        })
        if (released) {
          this.#targetPoll.clear(task.id)
          events.publish({ type: 'task.updated', task: await loadTask(db, task.id) })
        }
        continue
      }
      // A human explicitly resolved a capped task through D10.
      if ((stop.capped && task.status !== 'failed') || (!stop.capped && task.status !== 'blocked' && task.status !== stop.status)) {
        await db.transaction(async (tx) => {
          const locked = await lockLiveTask(tx, task.id)
          if (locked && locked.task.retryStop?.runId === stop.runId) await endStop(tx, task.id)
        })
        this.#targetPoll.clear(task.id)
        continue
      }
      if (stop.sessionId || task.leaseRunId) continue
      // Triage is a conversation in Reins (D36), started before the stop
      // names it: its id comes from the stop, so a pass that fails after
      // starting it, or one racing this one, names the same conversation
      const ref = taskRef(project.prefix, task.number)
      const reason = task.statusReason ?? REPETITION_REASON
      const id = conversationId(`recovery:${task.id}:${stop.runId ?? ''}:${stop.human}`)
      try {
        await this.#d.reins.startFor({ id, projectId: project.id, title: `Recovery: ${ref}`, text: triagePrompt(ref, reason), taskRef: ref, createdBy: SERVER_ACTOR, shown: false })
      } catch (error) {
        console.error(`Starting recovery triage for ${ref} failed; trying again next pass`, error)
        continue
      }
      const comment = await db.transaction(async (tx) => {
        const locked = await lockLiveTask(tx, task.id)
        if (!locked || !locked.task.retryStop || locked.task.retryStop.sessionId || locked.task.leaseRunId) return null
        await startTriage(tx, locked.task, id)
        return addComment(tx, task.id, { body: `${reason}. PM triage started. [Recovery conversation](/chat/${id})`, pinned: false }, SERVER_ACTOR)
      })
      if (comment) events.publish({ type: 'comment.created', comment })
    }
  }
}
