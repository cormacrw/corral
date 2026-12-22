import { catalogManifestSchema, DESIGN_APP, designRunnerMessageSchema, type CatalogManifest, type DesignAppMessage, type DesignCatalog, type DesignCatalogBuild, type DesignComponent, type DesignDeclaration, type DesignJobResult, type DesignOrigin, type DesignProject } from '@corral/contracts'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import { BundleError, bundlePath, taskRef, unpackBundle } from '@corral/core'
import { schema, type Database } from '@corral/db'
import type { BlobStore } from '@corral/db/blob-store'
import { emptyStatus, STABLE_PROTOCOL_VERSION, type AppPeer, type AppSession, type RunnerStatus, type StableHub } from '@corral/stable'
import { protocolMessageType } from '@corral/stable-protocol/protocol'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DesignLink, FactoryDesignersLink, ReinsLink } from '@corral/contracts/app-links'
import type { Actor } from '@corral/core'
import { DesignSessions } from './sessions.ts'
import { DesignVersions } from './versions.ts'
import { readDeclaration, readHead, readLastChange, RunnerGitHub, type BranchHead, type GitHubReader } from './github.ts'

const { designCatalogBuilds: builds, designProjects: projects } = schema

export const DESIGN_RUNNER_ROLE = 'design'
const ACTIVE = ['queued', 'building'] as const
// How long past its time limit a build may stay silent before it counts as lost
const LOST_GRACE_MS = 60_000
// A build whose runner keeps going away is given up after this many runners
const MAX_PLACEMENTS = 3
const UNPACKED_BUNDLES = 4
const ORIGIN_READS_AT_ONCE = 4

export class DesignError extends Error {
  readonly status: 404 | 409
  readonly code: string
  constructor(status: 404 | 409, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface DesignOptions {
  db: Database
  // Where bundles are kept, content-addressed (D8)
  blobs: BlobStore
  now?: (() => Date) | undefined
  // How often every project's default branch is read; 0 only on request
  refreshMinutes?: number | undefined
  buildTimeoutSeconds?: number | undefined
  // GitHub some other way than a runner's gh (tests)
  github?: GitHubReader | undefined
  // Designer agents and their Factory runs (D40): no Factory table is read here
  factory?: FactoryDesignersLink | undefined
  turnTimeoutSeconds?: number | undefined
  // Reins, where sending a version opens its Plan session (D41), and the
  // human it opens as
  reins?: Pick<ReinsLink, 'startFor'> | undefined
  owner?: Actor | undefined
  freezeTimeoutSeconds?: number | undefined
}

// Without Factory there is no designer to hold a session
const NO_DESIGNERS: FactoryDesignersLink = { designers: async () => [] }

type ProjectRow = typeof projects.$inferSelect
type BuildRow = typeof builds.$inferSelect
type BuildResult = Extract<DesignJobResult, { kind: 'catalog_build' }>

const summary = {
  id: builds.id, project: builds.project, status: builds.status, commit: builds.commit, commitTitle: builds.commitTitle, taskRef: builds.taskRef,
  runner: builds.runner, startedAt: builds.startedAt, finishedAt: builds.finishedAt, error: builds.error, log: builds.log
}
type BuildSummary = Pick<BuildRow, keyof typeof summary>

function toBuild(row: BuildSummary): DesignCatalogBuild {
  return {
    id: row.id, status: row.status, commit: row.commit, commitTitle: row.commitTitle, taskRef: row.taskRef, runner: row.runner,
    startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null, error: row.error, log: row.log
  }
}

// Design (D41): each project's component catalog. It follows Factory's
// projects, reads their default branch and declaration through a runner's
// gh, places one catalog build at a time per project on a runner taking
// `design`, checks and keeps the uploaded bundle, and serves it sandboxed.
// Embedded in Factory's server (the demo, tests) or standalone (service.ts).
export class Design {
  readonly reads = new RunnerGitHub()
  #db: Database
  #blobs: BlobStore
  #now: () => Date
  #github: GitHubReader
  #refreshMinutes: number
  #timeoutSeconds: number
  #session: AppSession | null = null
  #status: RunnerStatus = emptyStatus(STABLE_PROTOCOL_VERSION)
  #reconciled = new Set<string>()
  // Builds on runners now, by build id: one slot each
  #placed = new Map<string, string>()
  // How many times each unfinished build has been given to a runner
  #placements = new Map<string, number>()
  // Everything that changes builds runs one at a time, in order
  #serial: Promise<unknown> = Promise.resolve()
  #refreshing: Promise<void> | null = null
  #refreshDue = true
  #timer: NodeJS.Timeout | null = null
  #sweepTimer: NodeJS.Timeout | null = null
  #unpacked = new Map<string, Map<string, Uint8Array>>()
  #origins = new Map<string, DesignOrigin>()
  readonly sessions: DesignSessions
  readonly versions: DesignVersions

  constructor(options: DesignOptions) {
    this.#db = options.db
    this.#blobs = options.blobs
    this.#now = options.now ?? (() => new Date())
    this.#github = options.github ?? this.reads
    this.#refreshMinutes = options.refreshMinutes ?? 5
    this.#timeoutSeconds = options.buildTimeoutSeconds ?? 15 * 60
    const factory = options.factory ?? NO_DESIGNERS
    const turnTimeoutSeconds = options.turnTimeoutSeconds ?? 60 * 60
    this.sessions = new DesignSessions({
      db: this.#db, blobs: this.#blobs, now: this.#now, factory, turnTimeoutSeconds,
      connected: () => this.#session !== null,
      runners: () => this.#runners(),
      send: (runnerId, message) => this.#send(runnerId, message),
      inUse: () => this.#inUse(),
      check: archive => this.#check(archive),
      catalogManifest: async key => (await this.#currentCatalog(key))?.manifest ?? null
    })
    this.versions = new DesignVersions({
      db: this.#db, blobs: this.#blobs, now: this.#now,
      runners: () => this.#runners(),
      send: (runnerId, message) => this.#send(runnerId, message),
      inUse: () => this.#inUse(),
      catalogManifest: async key => (await this.#currentCatalog(key))?.manifest ?? null,
      reins: options.reins ?? null,
      owner: options.owner ?? { kind: 'human', userId: 'owner' },
      freezeTimeoutSeconds: options.freezeTimeoutSeconds ?? 5 * 60,
      versionSent: version => factory.versionSent?.(version) ?? Promise.resolve()
    })
    this.reads.onAvailable = () => {
      if (this.#refreshDue && this.#refreshMinutes > 0) void this.refresh()
    }
  }

  // ── lifecycle ───────────────────────────────────────────────────────

  // A build that was on a runner when Design last stopped can't be known to
  // be alive: it waits for a runner again, unless a newer commit already does
  async init(): Promise<void> {
    await this.#db.transaction(async (tx) => {
      for (const row of await tx.select({ id: builds.id, project: builds.project }).from(builds).where(eq(builds.status, 'building'))) {
        const [waiting] = await tx.select({ id: builds.id }).from(builds).where(and(eq(builds.project, row.project), eq(builds.status, 'queued')))
        if (waiting) await tx.update(builds).set({ status: 'failed', error: 'Design restarted during this build', finishedAt: this.#now() }).where(eq(builds.id, row.id))
        else await tx.update(builds).set({ status: 'queued', runner: null }).where(eq(builds.id, row.id))
      }
    })
    await this.sessions.init()
    await this.reconcile()
  }

  start(): void {
    if (!this.#sweepTimer) {
      this.#sweepTimer = setInterval(() => void this.sweep().catch(error => console.error('Design: sweep failed', error)), 15_000)
      this.#sweepTimer.unref()
    }
    if (this.#refreshMinutes <= 0 || this.#timer) return
    this.#timer = setInterval(() => void this.refresh(), this.#refreshMinutes * 60_000)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    if (this.#sweepTimer) clearInterval(this.#sweepTimer)
    this.#timer = null
    this.#sweepTimer = null
    this.#session?.detach()
    this.#session = null
    this.reads.detach()
    this.#reconciled.clear()
  }

  embed(hub: Pick<StableHub, 'attach'>): this {
    this.#session?.detach()
    this.#session = hub.attach(DESIGN_APP, DESIGN_CONTRACT, this.peer)
    return this
  }

  link(session: AppSession): this {
    this.#session?.detach()
    this.#session = session
    return this
  }

  // Resolves once everything asked of Design so far has been handled
  idle(): Promise<void> {
    return this.#serial.then(() => {}, () => {})
  }

  #run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#serial.then(work, work)
    this.#serial = result.catch(() => {})
    return result
  }

  // ── projects ────────────────────────────────────────────────────────

  // Factory's projects, read across schemas as Library reads them (D35). If
  // two refer to one repository, the oldest is its Design project.
  async reconcile(): Promise<void> {
    const rows = await this.#db.select({ key: schema.projects.slug, name: schema.projects.name, repository: schema.projects.repository, defaultBranch: schema.projects.defaultBranch })
      .from(schema.projects).orderBy(asc(schema.projects.createdAt), asc(schema.projects.id))
    const known = new Map((await this.#db.select().from(projects)).map(row => [row.key, row]))
    const repositories = new Set([...known.values()].map(row => row.repository.toLowerCase()))
    for (const row of rows) {
      if (!row.repository) continue
      const existing = known.get(row.key)
      if (!existing) {
        if (repositories.has(row.repository.toLowerCase())) continue
        repositories.add(row.repository.toLowerCase())
        await this.#db.insert(projects).values({ key: row.key, name: row.name, repository: row.repository, defaultBranch: row.defaultBranch }).onConflictDoNothing()
        this.#refreshDue = true
      } else if (existing.name !== row.name || existing.defaultBranch !== row.defaultBranch || existing.repository !== row.repository) {
        const moved = existing.defaultBranch !== row.defaultBranch || existing.repository !== row.repository
        // Another branch or repository: what was discovered no longer holds
        await this.#db.update(projects).set({ name: row.name, defaultBranch: row.defaultBranch, repository: row.repository, ...(moved && { headCommit: null, declaration: null }) }).where(eq(projects.key, row.key)).catch(() => {})
        if (moved) this.#refreshDue = true
      }
    }
  }

  // Every project's default branch, read once; a moved one gets its build
  refresh(): Promise<void> {
    this.#refreshing ??= (async () => {
      try {
        await this.reconcile()
        this.#refreshDue = !this.#github.canRead()
        if (this.#refreshDue) return
        for (const project of await this.#db.select().from(projects)) {
          await this.#refreshProject(project).catch(error => console.warn(`Design: could not read ${project.repository}: ${error instanceof Error ? error.message : String(error)}`))
        }
      } catch (error) {
        console.error('Design: refresh failed', error)
      } finally {
        this.#refreshing = null
      }
    })()
    return this.#refreshing
  }

  async #refreshProject(project: ProjectRow): Promise<BranchHead> {
    const head = await readHead(this.#github, project.repository, project.defaultBranch)
    if (head.commit !== project.headCommit) {
      await this.discovered(project.key, { ...head, declaration: await readDeclaration(this.#github, project.repository, head.commit) })
    }
    return head
  }

  // The default branch is at `commit`, with this declaration there: the
  // project's setup state follows it, and a declared project gets a build
  // of the commit unless its newest build is of it already
  discovered(key: string, head: BranchHead & { declaration: DesignDeclaration | null }): Promise<void> {
    return this.#run(async () => {
      await this.#db.update(projects).set({ headCommit: head.commit, declaration: head.declaration }).where(eq(projects.key, key))
      if (!head.declaration) {
        // Not set up any more: nothing waits to be built. A build already on
        // a runner ends as it will.
        await this.#db.delete(builds).where(and(eq(builds.project, key), eq(builds.status, 'queued')))
        return
      }
      const [newest] = await this.#db.select({ commit: builds.commit }).from(builds).where(eq(builds.project, key)).orderBy(desc(builds.startedAt)).limit(1)
      if (newest?.commit !== head.commit) await this.#queue(key, head)
      await this.#place()
    })
  }

  // Rebuild in the module: a build of the default branch's head, by hand
  async rebuild(key: string): Promise<DesignProject> {
    const project = await this.#project(key)
    const active = () => this.#db.select({ id: builds.id }).from(builds).where(and(eq(builds.project, key), inArray(builds.status, ACTIVE))).limit(1)
    const busy = new DesignError(409, 'build_in_progress', 'A catalog build is already queued or running')
    if ((await active()).length) throw busy
    // The newest head first: if the branch has moved, reading it starts the
    // build that was asked for
    let title: string | null = null
    if (this.#github.canRead()) title = await this.#refreshProject(project).then(head => head.title, () => null)
    await this.#run(async () => {
      const current = await this.#project(key)
      if (!current.declaration) throw new DesignError(409, 'not_set_up', 'This project declares no catalog build')
      if (!current.headCommit) throw new DesignError(409, 'not_discovered', 'The default branch has not been read yet')
      const [started] = await this.#db.select({ commit: builds.commit }).from(builds).where(and(eq(builds.project, key), inArray(builds.status, ACTIVE))).limit(1)
      if (started?.commit === current.headCommit) return
      if (started) throw busy
      const [last] = await this.#db.select({ title: builds.commitTitle }).from(builds).where(and(eq(builds.project, key), eq(builds.commit, current.headCommit))).limit(1)
      await this.#queue(key, { commit: current.headCommit, title: title ?? last?.title ?? current.headCommit.slice(0, 7) })
      await this.#place()
    })
    return (await this.projects()).find(p => p.key === project.key)!
  }

  async #project(key: string): Promise<ProjectRow> {
    const [row] = await this.#db.select().from(projects).where(eq(projects.key, key))
    if (!row) throw new DesignError(404, 'not_found', 'No such project')
    return row
  }

  // ── builds ──────────────────────────────────────────────────────────

  // One build waits per project: a newer commit replaces the one waiting,
  // so the commits in between are skipped (D41)
  async #queue(key: string, head: BranchHead): Promise<void> {
    const task = await this.#taskFor(key, head.commit)
    const values = { commit: head.commit, commitTitle: head.title, taskRef: task?.ref ?? null, startedAt: this.#now() }
    const waiting = await this.#db.update(builds).set(values).where(and(eq(builds.project, key), eq(builds.status, 'queued'))).returning({ id: builds.id })
    if (!waiting.length) await this.#db.insert(builds).values({ project: key, status: 'queued', ...values })
  }

  // The merged Factory task whose merge is this commit, read across schemas (D35)
  async #taskFor(key: string, commit: string): Promise<{ ref: string, title: string } | null> {
    const [task] = await this.#db.select({ prefix: schema.projects.prefix, number: schema.tasks.number, title: schema.tasks.title })
      .from(schema.tasks).innerJoin(schema.projects, eq(schema.projects.id, schema.tasks.projectId))
      .where(and(eq(schema.projects.slug, key), eq(schema.tasks.mergeCommitSha, commit))).limit(1)
    return task && task.number !== null ? { ref: taskRef(task.prefix, task.number), title: task.title } : null
  }

  #free(runner: RunnerStatus['runners'][number]): number {
    const mine = [...this.#placed.values(), ...this.sessions.placed.values(), ...this.versions.placed.values()].filter(id => id === runner.id).length
    return runner.slots - (runner.slotsInUseElsewhere ?? 0) - mine
  }

  // Runners taking `design` with a free slot, the freest first
  #runners(): RunnerStatus['runners'] {
    return this.#status.runners
      .filter(r => r.online && this.#reconciled.has(r.id) && !r.draining && !r.toolContractReason && (r.apps ?? [DESIGN_APP]).includes(DESIGN_APP) && r.roles.includes(DESIGN_RUNNER_ROLE) && this.#free(r) > 0)
      .sort((a, b) => this.#free(b) - this.#free(a))
  }

  // Waiting catalog builds, then waiting session turns, each oldest first
  async #placeAll(): Promise<void> {
    await this.#place()
    await this.sessions.place()
  }

  // Waiting builds go to runners taking `design`, oldest first; a project
  // whose build is running waits for it
  async #place(): Promise<void> {
    if (!this.#session) return
    const waiting = await this.#db.select({ build: builds, project: projects }).from(builds).innerJoin(projects, eq(projects.key, builds.project))
      .where(eq(builds.status, 'queued')).orderBy(asc(builds.startedAt))
    for (const { build, project } of waiting) {
      if (!project.declaration) continue
      const [running] = await this.#db.select({ id: builds.id }).from(builds).where(and(eq(builds.project, build.project), eq(builds.status, 'building')))
      if (running) continue
      const runner = this.#runners()[0]
      if (!runner) return
      await this.#db.update(builds).set({ status: 'building', runner: runner.id, startedAt: this.#now() }).where(eq(builds.id, build.id))
      this.#placed.set(build.id, runner.id)
      this.#placements.set(build.id, (this.#placements.get(build.id) ?? 0) + 1)
      this.#inUse()
      const message: DesignAppMessage = {
        type: 'job.request',
        job: { kind: 'catalog_build', buildId: build.id, repository: project.repository, commit: build.commit, timeoutSeconds: this.#timeoutSeconds, declaration: project.declaration }
      }
      if (!this.#send(runner.id, message)) {
        this.#placed.delete(build.id)
        this.#inUse()
        await this.#db.update(builds).set({ status: 'queued', runner: null }).where(eq(builds.id, build.id))
      }
    }
  }

  #send(runnerId: string, message: DesignAppMessage): boolean {
    try {
      return this.#session?.send(runnerId, message) ?? false
    } catch {
      return false
    }
  }

  #inUse(): void {
    const counts = new Map<string, number>()
    for (const runnerId of [...this.#placed.values(), ...this.sessions.placed.values(), ...this.versions.placed.values()]) counts.set(runnerId, (counts.get(runnerId) ?? 0) + 1)
    this.#session?.setInUse(counts)
  }

  // A runner's answer. Only the build Design placed on that runner, while it
  // is still running and the project's latest, can change anything: a build
  // Design gave up on or replaced is refused, whatever it uploads (D41).
  async #result(runnerId: string, result: BuildResult): Promise<void> {
    const [build] = await this.#db.select(summary).from(builds).where(eq(builds.id, result.buildId))
    const [newer] = build
      ? await this.#db.select({ id: builds.id }).from(builds).where(and(eq(builds.project, build.project), sql`${builds.status} <> 'queued'`, sql`${builds.startedAt} > ${build.startedAt.toISOString()}`)).limit(1)
      : []
    if (!build || build.status !== 'building' || build.runner !== runnerId || newer) {
      console.warn(`Design: refused a catalog build result from ${runnerId} for ${result.buildId}: it is not the project's latest placed build`)
      return
    }
    if (result.build.status === 'failed') return this.#finish(build.id, { error: result.build.error, log: result.build.log })
    const checked = this.#check(Buffer.from(result.build.bundle.dataBase64, 'base64'))
    if ('error' in checked) return this.#finish(build.id, { error: checked.error, log: result.build.log })
    const bundleBlob = await this.#blobs.put(checked.archive)
    await this.#finish(build.id, { bundleBlob, manifest: checked.manifest, log: result.build.log })
  }

  // The runner packed and checked it; Design checks again (D41): a sound
  // archive with a root index.html that is a regular file, and a catalog.json
  // that fits the manifest schema
  #check(archive: Uint8Array): { archive: Uint8Array, manifest: CatalogManifest } | { error: string } {
    let files: Map<string, Uint8Array>
    try {
      files = unpackBundle(archive)
    } catch (error) {
      if (error instanceof BundleError) return { error: `The bundle archive is invalid: ${error.message}` }
      throw error
    }
    if (!files.has('index.html')) return { error: 'The bundle has no index.html at its root' }
    const raw = files.get('catalog.json')
    if (!raw) return { error: 'The bundle has no catalog.json at its root' }
    let json: unknown
    try {
      json = JSON.parse(new TextDecoder().decode(raw))
    } catch {
      return { error: 'The bundle\'s catalog.json is not JSON' }
    }
    const manifest = catalogManifestSchema.safeParse(json)
    if (!manifest.success) return { error: `The bundle's catalog.json is invalid: ${z.prettifyError(manifest.error)}` }
    return { archive, manifest: manifest.data }
  }

  // A build's end. Failing leaves the previous catalog current, with the
  // error and log to show; then whatever waits for the project is placed.
  async #finish(id: string, end: { bundleBlob: string, manifest: CatalogManifest, log: string } | { error: string, log?: string | null }): Promise<void> {
    this.#placed.delete(id)
    this.#placements.delete(id)
    this.#inUse()
    await this.#db.update(builds).set({ status: 'error' in end ? 'failed' : 'succeeded', finishedAt: this.#now(), ...end }).where(and(eq(builds.id, id), eq(builds.status, 'building')))
    await this.#placeAll()
  }

  async #lose(where: ReturnType<typeof and>, error: string): Promise<void> {
    for (const row of await this.#db.select({ id: builds.id }).from(builds).where(and(eq(builds.status, 'building'), where))) await this.#finish(row.id, { error })
  }

  // Its runner went away or dropped it, which says nothing about the commit
  // (a deploy restarts runners right after the merge that started the build):
  // the build waits for a runner again, up to MAX_PLACEMENTS times. A newer
  // commit already waiting takes its place instead.
  async #retry(where: ReturnType<typeof and>, error: string): Promise<void> {
    for (const row of await this.#db.select({ id: builds.id, project: builds.project }).from(builds).where(and(eq(builds.status, 'building'), where))) {
      const [waiting] = await this.#db.select({ id: builds.id }).from(builds).where(and(eq(builds.project, row.project), eq(builds.status, 'queued')))
      if (waiting || (this.#placements.get(row.id) ?? 0) >= MAX_PLACEMENTS) {
        await this.#finish(row.id, { error })
        continue
      }
      this.#placed.delete(row.id)
      this.#inUse()
      await this.#db.update(builds).set({ status: 'queued', runner: null }).where(eq(builds.id, row.id))
    }
    await this.#place()
  }

  // A build silent past its time limit is lost; then anything waiting is placed
  sweep(): Promise<void> {
    return this.#run(async () => {
      const cutoff = new Date(this.#now().getTime() - this.#timeoutSeconds * 1000 - LOST_GRACE_MS)
      await this.#lose(sql`${builds.startedAt} < ${cutoff.toISOString()}`, 'The runner did not finish the build within its time limit')
      await this.sessions.sweep()
      await this.#placeAll()
    })
  }

  readonly peer: AppPeer = {
    runnerConnected: async (runnerId, activeRuns) => {
      this.#reconciled.add(runnerId)
      this.versions.lost(runnerId, activeRuns.map(run => run.runId), 'The runner lost the screenshot job')
      // What it should be building and no longer is
      const lost = [...this.#placed].filter(([id, runner]) => runner === runnerId && !activeRuns.some(run => run.runId === id)).map(([id]) => id)
      await this.#run(async () => {
        if (lost.length) await this.#retry(inArray(builds.id, lost), 'The runner lost the build')
        const lostTurns = (await this.sessions.onRunner(runnerId)).filter(id => !activeRuns.some(run => run.runId === id))
        await this.sessions.lost(lostTurns, 'The runner lost the turn')
        await this.#placeAll()
      })
    },
    runnerHeartbeat: () => {},
    runnerDisconnected: (runnerId) => {
      this.#reconciled.delete(runnerId)
      this.sessions.forgetRunner(runnerId)
      this.versions.lost(runnerId, null, 'The runner disconnected while taking the screenshots')
      void this.#run(async () => {
        await this.sessions.lost(await this.sessions.onRunner(runnerId), 'The runner disconnected during the turn')
        await this.#retry(eq(builds.runner, runnerId), 'The runner disconnected during the build')
        // Turns put back wait for another runner now, not the next status push
        await this.#placeAll()
      }).catch(error => console.error('Design: ending a lost build failed', error))
    },
    message: (runnerId, raw) => {
      const parsed = designRunnerMessageSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn(`Design protocol error (runner → design, ${protocolMessageType(raw)}): ${parsed.error.message}`)
        return
      }
      const message = parsed.data
      if (message.type === 'job.result' && message.result.kind === 'catalog_build') {
        const result = message.result
        void this.#run(() => this.#result(runnerId, result)).catch(error => console.error('Design: a build result failed', error))
        return
      }
      if (message.type === 'job.result' && message.result.kind === 'version_freeze') {
        this.versions.result(runnerId, message.result)
        return
      }
      if (message.type === 'session.worktrees') {
        this.sessions.worktrees(runnerId, message.sessionIds)
        return
      }
      const turn = message as Parameters<DesignSessions['handle']>[1]
      void this.#run(async () => {
        await this.sessions.handle(runnerId, turn)
        if (turn.type === 'job.result') await this.#placeAll()
      }).catch(error => console.error('Design: a session message failed', error))
    },
    status: (status) => {
      this.#status = status
      void this.#run(() => this.#placeAll()).catch(error => console.error('Design: placing builds failed', error))
    }
  }

  // ── reads ───────────────────────────────────────────────────────────

  async #state(project: ProjectRow) {
    const [[catalog], [active], [latest]] = await Promise.all([
      this.#db.select({ ...summary, manifest: builds.manifest, bundleBlob: builds.bundleBlob }).from(builds).where(and(eq(builds.project, project.key), eq(builds.status, 'succeeded'))).orderBy(desc(builds.startedAt)).limit(1),
      this.#db.select(summary).from(builds).where(and(eq(builds.project, project.key), inArray(builds.status, ACTIVE))).orderBy(asc(builds.status)).limit(1),
      this.#db.select(summary).from(builds).where(eq(builds.project, project.key)).orderBy(desc(builds.startedAt)).limit(1)
    ])
    // Newer than the catalog: what is building or waiting, else a failure since
    const build = active ?? (latest && latest.status === 'failed' && latest.id !== catalog?.id ? latest : null)
    const view: DesignProject = {
      key: project.key, name: project.name, repository: project.repository, defaultBranch: project.defaultBranch,
      setup: project.declaration ? 'declared' : 'not_set_up', declaration: project.declaration,
      catalog: catalog ? toBuild(catalog) : null, build: build ? toBuild(build) : null,
      components: catalog?.manifest?.components.length ?? 0,
      openSessions: (await this.sessions.counts(project.key)).total
    }
    return { view, catalog: catalog ?? null }
  }

  async projects(): Promise<DesignProject[]> {
    const rows = await this.#db.select().from(projects).orderBy(asc(projects.name), asc(projects.key))
    return Promise.all(rows.map(async row => (await this.#state(row)).view))
  }

  async catalog(key: string): Promise<DesignCatalog> {
    const project = await this.#project(key)
    const { view, catalog } = await this.#state(project)
    const components = catalog?.manifest?.components ?? []
    const origins = await this.#originsOf(project, catalog, components.map(c => c.source))
    const counts = await this.sessions.counts(project.key)
    return {
      project: view,
      components: components.map((c, i) => ({ id: c.id, title: c.title, group: c.group, source: c.source, stories: c.stories.length, origin: origins[i]!, openSessions: counts.byComponent.get(c.id) ?? 0 }))
    }
  }

  async component(key: string, id: string): Promise<DesignComponent> {
    const project = await this.#project(key)
    const { catalog } = await this.#state(project)
    const component = catalog?.manifest?.components.find(c => c.id === id)
    if (!component) throw new DesignError(404, 'not_found', 'No such component')
    const [origin] = await this.#originsOf(project, catalog, [component.source])
    return { ...component, project: key, origin: origin!, sessions: await this.sessions.list({ project: key, componentId: id }) }
  }

  // Where each source path last changed on the default branch as of the
  // catalog's commit: the commit and time from GitHub, the merged task from
  // Factory. Without a runner to read with, the catalog's own commit stands in.
  async #originsOf(project: ProjectRow, catalog: (BuildSummary) | null, sources: string[]): Promise<DesignOrigin[]> {
    if (!catalog) return []
    const fallbackTask = await this.#taskFor(project.key, catalog.commit)
    const fallbackRef = fallbackTask?.ref ?? catalog.taskRef
    const fallbackVersion = fallbackRef ? (await this.versions.pinnedTo([fallbackRef])).get(fallbackRef) ?? null : null
    const fallback: DesignOrigin = { commit: catalog.commit, mergedAt: (catalog.finishedAt ?? catalog.startedAt).toISOString(), taskRef: fallbackRef, taskTitle: fallbackTask?.title ?? null, version: fallbackVersion }
    const origins = new Array<DesignOrigin>(sources.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(ORIGIN_READS_AT_ONCE, sources.length) }, async () => {
      while (next < sources.length) {
        const index = next++
        const cacheKey = `${catalog.id}:${sources[index]}`
        let origin = this.#origins.get(cacheKey)
        if (!origin && this.#github.canRead()) {
          const change = await readLastChange(this.#github, project.repository, catalog.commit, sources[index]!).catch(() => null)
          if (change) {
            const task = await this.#taskFor(project.key, change.commit)
            const pinned = task ? (await this.versions.pinnedTo([task.ref])).get(task.ref) ?? null : null
            origin = { commit: change.commit, mergedAt: new Date(change.at).toISOString(), taskRef: task?.ref ?? null, taskTitle: task?.title ?? null, version: pinned }
            this.#origins.set(cacheKey, origin)
          }
        }
        origins[index] = origin ?? fallback
      }
    }))
    return origins
  }

  // A file of the project's current catalog bundle, for the sandboxed viewer
  async file(key: string, path: string): Promise<{ data: Uint8Array, path: string, build: string } | null> {
    const safe = bundlePath(path)
    if (!safe) return null
    const [catalog] = await this.#db.select({ id: builds.id, blob: builds.bundleBlob }).from(builds)
      .where(and(eq(builds.project, key), eq(builds.status, 'succeeded'))).orderBy(desc(builds.startedAt)).limit(1)
    if (!catalog?.blob) return null
    const data = (await this.#files(catalog.blob))?.get(safe)
    return data ? { data, path: safe, build: catalog.id } : null
  }

  async #files(blob: string): Promise<Map<string, Uint8Array> | null> {
    let files = this.#unpacked.get(blob)
    if (!files) {
      const archive = await this.#blobs.get(blob)
      if (!archive) return null
      files = unpackBundle(archive)
      this.#unpacked.set(blob, files)
      if (this.#unpacked.size > UNPACKED_BUNDLES) this.#unpacked.delete(this.#unpacked.keys().next().value!)
    }
    return files
  }

  async #currentCatalog(key: string): Promise<{ manifest: CatalogManifest | null } | undefined> {
    const [catalog] = await this.#db.select({ manifest: builds.manifest }).from(builds)
      .where(and(eq(builds.project, key), eq(builds.status, 'succeeded'))).orderBy(desc(builds.startedAt)).limit(1)
    return catalog
  }

  // ── sessions (D41) ──────────────────────────────────────────────────

  async startSession(input: { project: string, componentId: string | null, message: string }) {
    const id = await this.#run(() => this.sessions.start(input, () => this.#placeAll()))
    return this.sessions.detail(id)
  }

  async sendMessage(id: string, text: string) {
    await this.#run(() => this.sessions.message(id, text, () => this.#placeAll()))
    return this.sessions.detail(id)
  }

  async stopSession(id: string) {
    await this.#run(() => this.sessions.stop(id, () => this.#placeAll()))
    return this.sessions.detail(id)
  }

  // Send to Factory (D41): freeze the preview as the session's next version.
  // Not in the serial queue: it waits for a runner's screenshots.
  async sendVersion(id: string, note: string) {
    const version = await this.versions.send(id, note)
    this.sessions.changed(id)
    return version
  }

  // What Factory reads and tells of session versions (D41)
  readonly designLink: DesignLink = {
    getVersion: (sessionId, number) => this.versions.getVersion(sessionId, number),
    listVersions: sessionId => this.versions.listVersions(sessionId),
    buildTasks: async (versionId, tasks) => {
      await this.versions.buildTasks(versionId, tasks)
      const [row] = await this.#db.select({ sessionId: schema.designSessionVersions.sessionId }).from(schema.designSessionVersions).where(eq(schema.designSessionVersions.id, versionId))
      if (row) this.sessions.changed(row.sessionId)
    },
    sendVersion: (sessionId, note) => this.sendVersion(sessionId, note)
  }

  // A file of the session's preview: its newest successfully built turn's bundle
  async previewFile(id: string, path: string): Promise<{ data: Uint8Array, path: string, build: string } | null> {
    const safe = bundlePath(path)
    if (!safe) return null
    const preview = await this.sessions.previewBlob(id)
    if (!preview) return null
    const data = (await this.#files(preview.blob))?.get(safe)
    return data ? { data, path: safe, build: preview.turnId } : null
  }
}
