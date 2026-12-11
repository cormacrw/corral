import { type CreateDeploymentInput, type Deployment } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME, richTextToMarkdown, taskRef, type TaskType } from '@corral/core'
import { schema, type Database, type Executor } from '@corral/db'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { ApiFailure } from './errors.ts'
import type { EventBus } from './events.ts'
import { RunnerDisconnected, type RunnerHub } from './runner-hub.ts'

const { deployments, projects, tasks } = schema

const TYPE_HEADINGS: Record<TaskType, string> = { task: 'Tasks', bug: 'Bugs', spike: 'Spikes', design: 'Designs' }

type DeploymentRow = typeof deployments.$inferSelect

interface ShippedTask {
  ref: string
  type: TaskType
  title: string
  description: string
}

interface Changes {
  tasks: ShippedTask[]
  // Subjects of the commits that match no task
  commits: string[]
}

function toDeployment(row: DeploymentRow): Deployment {
  return {
    id: row.id,
    projectId: row.projectId,
    fromSha: row.fromSha,
    toSha: row.toSha,
    commits: row.commits,
    notes: row.notes,
    notesStatus: row.notesStatus,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString()
  }
}

// Records what a deploy shipped (D16). The project is found by its GitHub
// repository, ignoring case as GitHub does. A toSha already recorded for the
// project returns that record unchanged, so the deploy script can retry.
export async function recordDeployment(db: Executor, input: CreateDeploymentInput): Promise<{ deployment: Deployment, created: boolean }> {
  const [project] = await db.select({ id: projects.id }).from(projects)
    .where(sql`lower(${projects.repository}) = ${input.repository.toLowerCase()}`)
  if (!project) throw new ApiFailure(404, { code: 'not_found' })
  const [inserted] = await db.insert(deployments)
    .values({ projectId: project.id, fromSha: input.fromSha, toSha: input.toSha, commits: input.commits })
    .onConflictDoNothing({ target: [deployments.projectId, deployments.toSha] })
    .returning()
  if (inserted) return { deployment: toDeployment(inserted), created: true }
  const [existing] = await db.select().from(deployments)
    .where(and(eq(deployments.projectId, project.id), eq(deployments.toSha, input.toSha)))
  return { deployment: toDeployment(existing!), created: false }
}

export async function updateDeploymentInbox(db: Executor, events: EventBus, id: string, dismiss = false): Promise<Deployment> {
  const [row] = await db.update(deployments).set(dismiss
    ? { dismissedAt: new Date(), readAt: sql`coalesce(${deployments.readAt}, now())` }
    : { readAt: sql`coalesce(${deployments.readAt}, now())` }).where(eq(deployments.id, id)).returning()
  if (!row) throw new ApiFailure(404, { code: 'not_found' })
  const deployment = toDeployment(row)
  events.publish({ type: 'deployment.updated', deployment, ...(!dismiss && { markedRead: true as const }) })
  return deployment
}

interface ReleaseNotesDeps {
  db: Database
  events: EventBus
  runner: RunnerHub
}

// Writes the release notes of pending deployments, one at a time and oldest
// first (D11). Each is a setup job, not a run, so it holds no PM slot. A
// deployment stays pending while no runner can take the job; `sweep` runs
// again when one connects, which also covers a server restart.
export class ReleaseNotes {
  #d: ReleaseNotesDeps
  #sweeping: Promise<void> | null = null
  #again = false
  #stopped = false

  constructor(deps: ReleaseNotesDeps) {
    this.#d = deps
  }

  // Never rejects. A call during a sweep makes that sweep look again.
  sweep(): Promise<void> {
    if (this.#stopped) return Promise.resolve()
    this.#again = true
    if (this.#sweeping) return this.#sweeping
    this.#sweeping = (async () => {
      try {
        while (this.#again && !this.#stopped) {
          this.#again = false
          await this.#drain()
        }
      } catch (error) {
        console.error('Writing release notes failed', error)
      } finally {
        this.#sweeping = null
      }
    })()
    return this.#sweeping
  }

  async stop(): Promise<void> {
    this.#stopped = true
    this.#again = false
    await this.#sweeping
  }

  async #drain(): Promise<void> {
    const { db, runner } = this.#d
    // The PM's runtime was Factory's to know; Juno is Reins' now (D36)
    const runtime = DEFAULT_AGENT_RUNTIME
    while (!this.#stopped && runner.pick(runtime)) {
      const [row] = await db.select().from(deployments).where(eq(deployments.notesStatus, 'pending')).orderBy(asc(deployments.createdAt)).limit(1)
      if (!row) return
      // If a pending row couldn't be written right now (e.g. runner dropped),
      // stop draining rather than spinning on the same row
      if (!(await this.#write(row, runtime))) return
    }
  }

  async #write(row: DeploymentRow, runtime: string): Promise<boolean> {
    const changes = await this.#changes(row)
    if (changes.tasks.length === 0 && changes.commits.length === 0) {
      await this.#save(row.id, 'No changes were listed for this deployment.', 'ready')
      return true
    }
    const [project] = await this.#d.db.select({ name: projects.name }).from(projects).where(eq(projects.id, row.projectId))
    if (!project) return false
    let answer: string
    try {
      const result = await this.#d.runner.request({ kind: 'release_notes', runtime, prompt: releaseNotesPrompt({ projectName: project.name, ...changes }) }, undefined, runtime)
      answer = result.notes.trim()
      if (!answer) throw new Error('Empty release notes')
    } catch (error) {
      // No answer is coming from a runner that went away: stays pending
      if (error instanceof RunnerDisconnected || error instanceof ApiFailure) return false
      console.error(`Release notes for deployment ${row.id} failed; using the plain list`, error instanceof Error ? error.message : error)
      await this.#save(row.id, fallbackNotes(changes), 'failed')
      return true
    }
    await this.#save(row.id, withEveryChange(answer, changes), 'ready')
    return true
  }

  // Each commit is a task's merge commit in this project, or stays a subject
  async #changes(row: DeploymentRow): Promise<Changes> {
    const { db } = this.#d
    const shas = row.commits.map(c => c.sha)
    const matched = shas.length === 0
      ? []
      : await db.select({ task: tasks, prefix: projects.prefix }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id))
          .where(and(eq(tasks.projectId, row.projectId), inArray(tasks.mergeCommitSha, shas), isNull(tasks.deletedAt)))
          .orderBy(asc(tasks.number))
    const merged = new Set(matched.map(m => m.task.mergeCommitSha))
    return {
      tasks: matched.map(({ task, prefix }) => ({ ref: taskRef(prefix, task.number), type: task.type, title: task.title, description: richTextToMarkdown(task.description) })),
      commits: row.commits.filter(c => !merged.has(c.sha)).map(c => c.subject)
    }
  }

  async #save(id: string, notes: string, notesStatus: 'ready' | 'failed'): Promise<void> {
    const [updated] = await this.#d.db.update(deployments).set({ notes, notesStatus })
      .where(and(eq(deployments.id, id), eq(deployments.notesStatus, 'pending'))).returning()
    if (updated) this.#d.events.publish({ type: 'deployment.updated', deployment: toDeployment(updated) })
  }
}

// The plain list when the model can't write the notes
export function fallbackNotes(changes: Changes): string {
  const types = Object.keys(TYPE_HEADINGS) as TaskType[]
  const groups = types.map((type) => {
    const lines = changes.tasks.filter(t => t.type === type).map(t => `- ${t.ref} ${t.title}`)
    return lines.length ? `## ${TYPE_HEADINGS[type]}\n\n${lines.join('\n')}` : ''
  })
  const commits = changes.commits.length ? `## Other commits\n\n${changes.commits.map(subject => `- ${subject}`).join('\n')}` : ''
  return [...groups, commits].filter(Boolean).join('\n\n')
}

// A task or commit the model left out is added at the end, so the notes
// always cover everything that shipped
export function withEveryChange(notes: string, changes: Changes): string {
  const missing = [
    ...changes.tasks.filter(t => !new RegExp(`\\b${t.ref}\\b`).test(notes)).map(t => `- ${t.title} (${t.ref})`),
    ...changes.commits.filter(subject => !notes.includes(subject)).map(subject => `- ${subject}`)
  ]
  return missing.length ? `${notes}\n\n## Also in this deployment\n\n${missing.join('\n')}` : notes
}

// A deployment's release notes (COR-128). `tasks` are the shipped tasks and
// `commits` the subjects of commits that match no task.
function releaseNotesPrompt(input: { projectName: string, tasks: { ref: string, type: string, title: string, description: string }[], commits: string[] }): string {
  const tasks = input.tasks.map(t => `- ${t.ref} (${t.type}): ${t.title}${t.description ? `\n  ${t.description.slice(0, 1000).replace(/\s*\n\s*/g, ' ')}` : ''}`)
  return [
    `Write short, user-facing release notes in markdown for a deployment of "${input.projectName}". Say what changed for someone using it, not how it was built. Use the headings "## Features", "## Fixes" and "## Other changes", leaving out any with nothing under it, with one bullet per change. End each bullet with the ref of its task, such as (${input.tasks[0]?.ref ?? 'ABC-12'}). Every task below gets a bullet. Every commit under "Commits with no task" gets a bullet under "## Other changes" with its subject exactly as written. Reply with the notes only, with no introduction.`,
    tasks.length ? `Tasks:\n${tasks.join('\n')}` : '',
    input.commits.length ? `Commits with no task:\n${input.commits.map(subject => `- ${subject}`).join('\n')}` : ''
  ].filter(Boolean).join('\n\n')
}
