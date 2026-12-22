import type { DesignVersion } from '@corral/contracts'
import type { DesignLink } from '@corral/contracts/app-links'
import { taskRef } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { EventBus } from './events.ts'

const { projects, taskDesignPins, tasks } = schema

// Tells Design the build tasks pinned to each session version, with their
// statuses (D41), for the session's sent strip and the component's origin.
// Every task Factory creates or changes is published as an event, so this
// listens there instead of at each place a pin is written or a status
// moves: a plan's Drafts, approval, runs and merges all pass through it.
// Each version's list is sent whole, only when it changed, one at a time.
export class SessionPinReports {
  #db: Database
  #design: () => DesignLink | null
  #sent = new Map<string, string>()
  #queue = new Map<string, Promise<void>>()
  #unsubscribe: () => void

  constructor(deps: { db: Database, events: EventBus, design: () => DesignLink | null }) {
    this.#db = deps.db
    this.#design = deps.design
    this.#unsubscribe = deps.events.subscribe((event) => {
      if ((event.type === 'task.created' || event.type === 'task.updated') && event.task.design?.taskRef === null) void this.taskChanged(event.task.id)
    })
  }

  stop(): void {
    this.#unsubscribe()
  }

  // Resolves once the task's version has been reported, or failed to be
  async taskChanged(taskId: string): Promise<void> {
    const [pin] = await this.#db.select({ versionId: taskDesignPins.sessionVersionId }).from(taskDesignPins).where(eq(taskDesignPins.taskId, taskId))
    if (!pin?.versionId) return
    await this.#report(pin.versionId)
  }

  #report(versionId: string): Promise<void> {
    const next = (this.#queue.get(versionId) ?? Promise.resolve()).then(() => this.#send(versionId)).catch((error: unknown) => {
      // The next change sends the whole list again
      this.#sent.delete(versionId)
      console.warn(`Factory: could not tell Design the tasks pinned to version ${versionId}`, error)
    })
    this.#queue.set(versionId, next)
    void next.finally(() => {
      if (this.#queue.get(versionId) === next) this.#queue.delete(versionId)
    })
    return next
  }

  async #send(versionId: string): Promise<void> {
    const link = this.#design()
    if (!link) return
    const rows = await this.#db.select({ prefix: projects.prefix, number: tasks.number, title: tasks.title, status: tasks.status })
      .from(taskDesignPins).innerJoin(tasks, eq(tasks.id, taskDesignPins.taskId)).innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(taskDesignPins.sessionVersionId, versionId), isNull(tasks.deletedAt))).orderBy(asc(tasks.number))
    const list: DesignVersion['tasks'] = rows.map(r => ({ ref: taskRef(r.prefix, r.number), title: r.title, status: r.status }))
    const key = JSON.stringify(list)
    if (this.#sent.get(versionId) === key) return
    await link.buildTasks(versionId, list)
    this.#sent.set(versionId, key)
  }
}
