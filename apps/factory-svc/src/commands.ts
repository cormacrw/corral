import type { Agent, Comment, CreateAgentInput, CreateProjectInput, CreateTaskInput, Delivery, DeliveryDetail, HumanTransitionInput, PatchAgentInput, PatchDeliveryInput, PatchProfileInput, PatchProjectInput, PatchTaskInput, Profile, Project, ShownHumanCheck, Task } from '@corral/contracts'
import type { Actor } from '@corral/core'
import type { Database, ProjectRow, TaskRow } from '@corral/db'
import { patchProfile, setAgentAvatar, setUserAvatar, type AvatarImage } from './avatars.ts'
import type { BlobStore } from './blob-store.ts'
import { addComment } from './comments.ts'
import { getDelivery, patchDelivery, setDeliveryDependencies, withInvalidatedDeliveries } from './deliveries.ts'
import type { EventBus } from './events.ts'
import type { MergeOrchestrator } from './merge.ts'
import { createProject, patchProject, setProjectThumbnail } from './projects.ts'
import { createAgent, listAgents, patchAgent } from './runs.ts'
import type { RunnerHub } from './runner-hub.ts'
import { requireRuntimeCli } from './setup.ts'
import { loadTask } from './task-views.ts'
import { addSubtask, createTask, patchTask, transitionTask, type TaskContentEdit } from './tasks.ts'

interface CommandsDeps {
  db: Database
  events: EventBus
  blobs: BlobStore
  runner: RunnerHub
  merges: Pick<MergeOrchestrator, 'humanApprove'>
  now(): Date
  // Tells a run holding the task about an edit to the text it works to
  noticeTaskEdit(taskId: string, edit: TaskContentEdit, actor: Actor): Promise<void>
  wake(taskIds?: readonly string[]): void
}

// The changes people and the PM make to projects, agents, tasks and parents.
// Each commits, publishes what it changed (with the deliveries whose review it
// invalidated) and wakes the scheduler where work may now start, so the HTTP
// routes and the PM's tools do the same thing.
export class Commands {
  #d: CommandsDeps

  constructor(deps: CommandsDeps) {
    this.#d = deps
  }

  async createProject(input: CreateProjectInput, actor: Actor): Promise<Project> {
    const project = await createProject(this.#d.db, input, actor)
    this.#d.events.publish({ type: 'project.created', project })
    return project
  }

  async patchProject(row: ProjectRow, input: PatchProjectInput, actor: Actor): Promise<Project> {
    const project = await patchProject(this.#d.db, row, input, actor)
    this.#d.events.publish({ type: 'project.updated', project })
    this.#d.wake()
    return project
  }

  async setProjectThumbnail(row: ProjectRow, blob: string | null, actor: Actor): Promise<Project> {
    const project = await setProjectThumbnail(this.#d.db, row, blob, actor)
    this.#d.events.publish({ type: 'project.updated', project })
    return project
  }

  async createAgent(input: CreateAgentInput, actor: Actor): Promise<Agent> {
    await requireRuntimeCli(this.#d.runner, input.runtime)
    return this.#agentChanged(await createAgent(this.#d.db, input, actor))
  }

  async patchAgent(agentId: string, input: PatchAgentInput, actor: Actor): Promise<Agent> {
    if (input.runtime) await requireRuntimeCli(this.#d.runner, input.runtime)
    return this.#agentChanged(await patchAgent(this.#d.db, agentId, input, actor))
  }

  async setAgentAvatar(agentId: string, image: AvatarImage): Promise<Agent> {
    await setAgentAvatar(this.#d.db, this.#d.blobs, agentId, image)
    const agent = (await listAgents(this.#d.db)).find(a => a.id === agentId)!
    this.#d.events.publish({ type: 'agent.updated', agent })
    return agent
  }

  #agentChanged(agent: Agent): Agent {
    this.#d.events.publish({ type: 'agent.updated', agent })
    this.#d.wake()
    return agent
  }

  async patchProfile(userId: string, input: PatchProfileInput): Promise<Profile> {
    return this.#profileChanged(await patchProfile(this.#d.db, userId, input))
  }

  async setUserAvatar(userId: string, image: AvatarImage): Promise<Profile> {
    return this.#profileChanged(await setUserAvatar(this.#d.db, this.#d.blobs, userId, image))
  }

  #profileChanged(profile: Profile): Profile {
    this.#d.events.publish({ type: 'profile.updated', profile })
    return profile
  }

  async createTask(project: ProjectRow, input: CreateTaskInput, actor: Actor): Promise<Task> {
    const { db, events } = this.#d
    const task = await loadTask(db, await withInvalidatedDeliveries(db, events, invalidatedDeliveries => createTask(db, project, input, actor, { invalidatedDeliveries })))
    events.publish({ type: 'task.created', task })
    return task
  }

  // Makes a parent of the task if it isn't one yet
  async addSubtask(project: ProjectRow, taskId: string, input: CreateTaskInput, actor: Actor): Promise<Task> {
    const { db, events } = this.#d
    const created = await loadTask(db, await withInvalidatedDeliveries(db, events, invalidatedDeliveries => addSubtask(db, project, taskId, input, actor, { invalidatedDeliveries })))
    events.publish({ type: 'task.created', task: created })
    if (created.parentTask) events.publish({ type: 'task.updated', task: await loadTask(db, created.parentTask.id) })
    this.#d.wake([created.id])
    return created
  }

  // A D10 transition the human asked for. Approval starts work at once (flows.md step 1).
  async transitionTask(taskId: string, input: HumanTransitionInput, actor: Actor, options: { comment?: string | undefined } = {}): Promise<Task> {
    const { db, events } = this.#d
    await withInvalidatedDeliveries(db, events, invalidatedDeliveries => transitionTask(db, taskId, input, actor, { ...options, invalidatedDeliveries }))
    return this.taskChanged(taskId)
  }

  // The edit is saved either way; telling the run is best effort (PRD §7.3).
  // `paused` pauses or resumes claims on it in the same write, and `check`
  // refuses an edit once the task is locked.
  async patchTask(project: ProjectRow, taskId: string, input: PatchTaskInput, actor: Actor, options: { paused?: boolean | undefined, check?: (task: TaskRow) => void } = {}): Promise<Task> {
    const { db, events } = this.#d
    const edit = await withInvalidatedDeliveries(db, events, invalidatedDeliveries => patchTask(db, project, taskId, input, actor, { ...options, invalidatedDeliveries, now: this.#d.now() }))
    if (edit) await this.#d.noticeTaskEdit(taskId, edit, actor).catch(error => console.error(`Telling the run about the edit to task ${taskId} failed`, error))
    return this.taskChanged(taskId)
  }

  // Approve a mergeable task for the merge pass; spikes finish here
  async approveTask(taskId: string, actor: Actor, note?: string, shownChecks?: ShownHumanCheck[]): Promise<Task> {
    await this.#d.merges.humanApprove(taskId, actor, note, shownChecks)
    return this.taskChanged(taskId)
  }

  async addComment(taskId: string, input: { body: string, pinned: boolean }, actor: Actor): Promise<Comment> {
    const comment = await addComment(this.#d.db, taskId, input, actor)
    this.#d.events.publish({ type: 'comment.created', comment })
    this.#d.wake([taskId])
    return comment
  }

  async patchDelivery(parentId: string, input: PatchDeliveryInput, actor: Actor): Promise<Delivery> {
    const delivery = await patchDelivery(this.#d.db, parentId, input, actor)
    this.#d.events.publish({ type: 'delivery.updated', delivery })
    return delivery
  }

  // Every delivery of the project, whose waits may all have changed
  async setDeliveryDependencies(parentId: string, dependsOn: string[], actor: Actor): Promise<Delivery[]> {
    const updated = await setDeliveryDependencies(this.#d.db, parentId, dependsOn, actor)
    for (const delivery of updated) this.#d.events.publish({ type: 'delivery.updated', delivery })
    await this.#tasksOf(parentId)
    return updated
  }

  // A task with subtasks: its content and what it waits on, in one write
  async updateParent(parentId: string, change: { fields: PatchDeliveryInput, dependsOn?: string[] | undefined }, actor: Actor): Promise<DeliveryDetail> {
    const updatedDeliveries = await this.#d.db.transaction(async (tx) => {
      const patched = await patchDelivery(tx, parentId, change.fields, actor)
      return change.dependsOn !== undefined ? setDeliveryDependencies(tx, parentId, change.dependsOn, actor) : [patched]
    })
    for (const delivery of updatedDeliveries) this.#d.events.publish({ type: 'delivery.updated', delivery })
    const detail = await getDelivery(this.#d.db, parentId)
    await this.#tasksOf(parentId, detail)
    return detail
  }

  async #tasksOf(parentId: string, detail?: DeliveryDetail): Promise<void> {
    const { tasks } = detail ?? await getDelivery(this.#d.db, parentId)
    for (const task of tasks) this.#d.events.publish({ type: 'task.updated', task })
    this.#d.wake(tasks.map(t => t.id))
  }

  // Published after the commit, so listeners never see a rolled-back state
  async taskChanged(taskId: string): Promise<Task> {
    const task = await loadTask(this.#d.db, taskId)
    this.#d.events.publish({ type: 'task.updated', task })
    this.#d.wake([taskId])
    return task
  }
}
