import type { CatalogManifest, DesignAppMessage, DesignJobResult, DesignMessage, DesignRunnerMessage, DesignSession, DesignSessionSummary, DesignStoryRef, DesignTurn, DesignVersion, RunEvent } from '@corral/contracts'
import type { DesignerLoad, FactoryDesignersLink } from '@corral/contracts/app-links'
import { schema, type Database } from '@corral/db'
import type { BlobStore } from '@corral/db/blob-store'
import type { RunnerStatus } from '@corral/stable'
import { and, asc, count, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'

const { designProjects: projects, designSessions: sessions, designTurns: turns, designMessages: messages, designSessionLeases: leases, designSessionVersions: versions, designVersionTasks: versionTasks } = schema

type ProjectRow = typeof projects.$inferSelect
type SessionRow = typeof sessions.$inferSelect
type TurnRow = typeof turns.$inferSelect
type TurnResult = Extract<DesignJobResult, { kind: 'session_turn' }>
type Lease = { sessionId: string, turnId: string, epoch: number }
type Runner = RunnerStatus['runners'][number]

// A turn holds its session's runner while the designer works and the preview rebuilds
const ACTIVE = ['queued', 'running', 'rebuilding'] as const
const ON_RUNNER = ['running', 'rebuilding'] as const
// A turn whose runners keep going away is given up after this many
const MAX_PLACEMENTS = 3
const LOST_GRACE_MS = 60_000
const WARM_SECONDS = 300

export class SessionError extends Error {
  readonly status: 404 | 409
  readonly code: string
  constructor(status: 404 | 409, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

// What a session needs of Design around it: runners, slots, the bundle checks
export interface SessionHost {
  db: Database
  blobs: BlobStore
  now(): Date
  factory: FactoryDesignersLink
  turnTimeoutSeconds: number
  connected(): boolean
  // Runners taking `design` with a free slot, the freest first
  runners(): Runner[]
  send(runnerId: string, message: DesignAppMessage): boolean
  // The slots placed turns hold changed
  inUse(): void
  check(archive: Uint8Array): { archive: Uint8Array, manifest: CatalogManifest } | { error: string }
  catalogManifest(project: string): Promise<CatalogManifest | null>
}

// What the web hears live (D41), as Reins tells it about Chat turns: a
// session changed, or its running turn's transcript grew
export type DesignEvent =
  | { type: 'design.session', sessionId: string }
  | { type: 'design.turn.events', sessionId: string, turnId: string, events: RunEvent[] }

const iso = (date: Date | null) => date?.toISOString() ?? null

// Stories a turn's manifest adds or changes against the project's catalog,
// by stable component and story id (D41)
export function storyChanges(manifest: CatalogManifest, catalog: CatalogManifest | null): (DesignStoryRef & { change: 'added' | 'changed' })[] {
  const known = new Map((catalog?.components ?? []).map(c => [c.id, c]))
  const out: (DesignStoryRef & { change: 'added' | 'changed' })[] = []
  for (const component of manifest.components) {
    const before = known.get(component.id)
    const shape = (c: typeof component) => JSON.stringify({ ...c, stories: undefined })
    const componentChanged = before ? shape(component) !== shape(before) : false
    for (const story of component.stories) {
      const old = before?.stories.find(s => s.id === story.id)
      if (!old) out.push({ componentId: component.id, storyId: story.id, change: 'added' })
      else if (componentChanged || JSON.stringify(old) !== JSON.stringify(story)) out.push({ componentId: component.id, storyId: story.id, change: 'changed' })
    }
  }
  return out
}

// Design's live sessions (D41): a conversation with a designer on its own
// leased `design/session-<id>` branch, one turn at a time, each turn placed
// on a runner taking `design` and counted against the designer's
// concurrency across Factory's design runs and Design's sessions, and a
// preview that always serves the session's last good bundle
export class DesignSessions {
  #host: SessionHost
  // Turns on runners now, by turn id: one slot each
  readonly placed = new Map<string, string>()
  #placements = new Map<string, number>()
  #live = new Map<string, RunEvent[]>()
  // Sessions whose writable worktree each runner reports holding (D41)
  #worktrees = new Map<string, Set<string>>()
  #listeners = new Set<(event: DesignEvent) => void>()

  constructor(host: SessionHost) {
    this.#host = host
  }

  get #db() {
    return this.#host.db
  }

  subscribe(listener: (event: DesignEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  // Something outside the turns changed it (a version sent, its build tasks)
  changed(sessionId: string): void {
    this.#publish({ type: 'design.session', sessionId })
  }

  #publish(event: DesignEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('Design event listener failed', error)
      }
    }
  }

  // A turn on a runner when Design last stopped keeps its lease and slot: its
  // runner, reconnecting, says whether it still has it (runnerConnected),
  // and one that never answers is lost when the lease runs out (sweep)
  async init(): Promise<void> {
    for (const turn of await this.#db.select({ id: turns.id, runner: turns.runner }).from(turns).where(inArray(turns.status, [...ON_RUNNER]))) {
      if (turn.runner) this.placed.set(turn.id, turn.runner)
    }
  }

  // ── writes ──────────────────────────────────────────────────────────

  async #designer(): Promise<DesignerLoad> {
    const designers = await this.#host.factory.designers()
    const designer = designers.find(d => !d.paused) ?? designers[0]
    if (!designer) throw new SessionError(409, 'no_designer', 'There is no designer agent to hold the session')
    return designer
  }

  async start(input: { project: string, componentId: string | null, message: string }, place: () => Promise<void>): Promise<string> {
    const [project] = await this.#db.select().from(projects).where(eq(projects.key, input.project))
    if (!project) throw new SessionError(404, 'not_found', 'No such project')
    const designer = await this.#designer()
    const title = input.message.split('\n')[0]!.trim().slice(0, 80)
    const id = crypto.randomUUID()
    await this.#db.transaction(async (tx) => {
      await tx.insert(sessions).values({ id, project: project.key, title, branch: `design/session-${id}`, designer: designer.id, components: input.componentId ? [input.componentId] : [] })
      await tx.insert(leases).values({ sessionId: id })
      await this.#turn(tx, id, input.message)
    })
    await place()
    this.#publish({ type: 'design.session', sessionId: id })
    return id
  }

  // A message is the next turn; refused while one is queued, running or rebuilding
  async message(id: string, text: string, place: () => Promise<void>): Promise<void> {
    await this.#session(id)
    const [active] = await this.#db.select({ id: turns.id }).from(turns).where(and(eq(turns.sessionId, id), inArray(turns.status, [...ACTIVE]))).limit(1)
    if (active) throw new SessionError(409, 'turn_in_progress', 'The designer is still on the last message')
    try {
      await this.#db.transaction(tx => this.#turn(tx, id, text))
    } catch (error) {
      // design_active_turn: another message got there first
      if (String((error as { cause?: unknown }).cause ?? error).includes('design_active_turn')) throw new SessionError(409, 'turn_in_progress', 'The designer is still on the last message')
      throw error
    }
    await place()
    this.#publish({ type: 'design.session', sessionId: id })
  }

  async #turn(tx: Parameters<Parameters<Database['transaction']>[0]>[0], sessionId: string, text: string): Promise<void> {
    const [last] = await tx.select({ number: turns.number }).from(turns).where(eq(turns.sessionId, sessionId)).orderBy(desc(turns.number)).limit(1)
    const now = this.#host.now()
    const [turn] = await tx.insert(turns).values({ sessionId, number: (last?.number ?? 0) + 1, status: 'queued', startedAt: now }).returning({ id: turns.id })
    await tx.insert(messages).values({ sessionId, turnId: turn!.id, role: 'human', text, createdAt: now })
    await tx.update(sessions).set({ updatedAt: now }).where(eq(sessions.id, sessionId))
  }

  // Stop: a queued turn just ends; a running one is told to stop and its
  // lease released, so nothing it sends later is taken
  async stop(id: string, place: () => Promise<void>): Promise<void> {
    await this.#session(id)
    const [turn] = await this.#db.select().from(turns).where(and(eq(turns.sessionId, id), inArray(turns.status, [...ACTIVE]))).limit(1)
    if (!turn) throw new SessionError(409, 'no_turn', 'Nothing is running in this session')
    if (turn.status !== 'queued' && turn.runner && turn.epoch) {
      this.#host.send(turn.runner, { type: 'turn.stop', sessionId: id, turnId: turn.id, epoch: turn.epoch, reason: 'Stopped by the human' })
    }
    await this.#end(turn, { status: 'failed', outcome: { kind: 'stopped', summary: 'Stopped' } }, { role: 'designer', kind: 'error', text: 'Stopped.' })
    await place()
  }

  async #end(turn: TurnRow, set: Partial<typeof turns.$inferInsert>, message: { role: DesignMessage['role'], kind: DesignMessage['kind'], text: string } | null): Promise<void> {
    const now = this.#host.now()
    await this.#db.transaction(async (tx) => {
      await tx.update(turns).set({ endedAt: now, ...set }).where(and(eq(turns.id, turn.id), inArray(turns.status, [...ACTIVE])))
      await tx.update(leases).set({ turnId: null, runner: null, expiresAt: null }).where(and(eq(leases.sessionId, turn.sessionId), eq(leases.turnId, turn.id)))
      if (message) await tx.insert(messages).values({ sessionId: turn.sessionId, turnId: turn.id, createdAt: now, ...message })
      await tx.update(sessions).set({ updatedAt: now }).where(eq(sessions.id, turn.sessionId))
    })
    this.placed.delete(turn.id)
    this.#placements.delete(turn.id)
    this.#live.delete(turn.id)
    this.#host.inUse()
    this.#publish({ type: 'design.session', sessionId: turn.sessionId })
  }

  // ── placement ───────────────────────────────────────────────────────

  // Waiting turns, oldest first, each on the runner holding its session's
  // worktree if it can, else any runner taking `design`, while the designer
  // has a unit of concurrency free across Factory's runs and these turns
  async place(): Promise<void> {
    if (!this.#host.connected()) return
    // Oldest first by the message that asked for the turn, so a turn put
    // back after its runner went away keeps its place
    const waiting = await this.#db.select({ turn: turns, session: sessions, project: projects }).from(turns)
      .innerJoin(sessions, eq(sessions.id, turns.sessionId)).innerJoin(projects, eq(projects.key, sessions.project))
      .innerJoin(messages, and(eq(messages.turnId, turns.id), eq(messages.role, 'human')))
      .where(eq(turns.status, 'queued')).orderBy(asc(messages.createdAt), asc(turns.number))
    if (!waiting.length) return
    let designers: DesignerLoad[]
    try {
      designers = await this.#host.factory.designers()
    } catch (error) {
      console.warn(`Design: could not read designer load from Factory: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    for (const { turn, session, project } of waiting) {
      if (!project.headCommit) continue
      const designer = designers.find(d => d.id === session.designer)
      if (!designer || designer.paused) continue
      const [mine] = await this.#db.select({ n: count() }).from(turns).innerJoin(sessions, eq(sessions.id, turns.sessionId))
        .where(and(eq(sessions.designer, designer.id), inArray(turns.status, [...ON_RUNNER])))
      if (designer.factoryRuns + mine!.n >= designer.concurrency) continue
      const free = this.#host.runners()
      if (!free.length) return
      const runner = free.find(r => this.#worktrees.get(r.id)?.has(session.id)) ?? free.find(r => r.id === session.runner) ?? free[0]!
      await this.#placeOn(turn, session, project, designer, runner.id)
    }
  }

  async #placeOn(turn: TurnRow, session: SessionRow, project: ProjectRow, designer: DesignerLoad, runnerId: string): Promise<void> {
    const now = this.#host.now()
    const expiresAt = new Date(now.getTime() + this.#host.turnTimeoutSeconds * 1000 + LOST_GRACE_MS)
    const epoch = await this.#db.transaction(async (tx) => {
      const [lease] = await tx.update(leases).set({ epoch: sql`${leases.epoch} + 1`, turnId: turn.id, runner: runnerId, expiresAt })
        .where(and(eq(leases.sessionId, session.id), sql`${leases.turnId} is null`)).returning({ epoch: leases.epoch })
      if (!lease) return null
      await tx.update(turns).set({ status: 'running', runner: runnerId, epoch: lease.epoch, startedAt: now }).where(eq(turns.id, turn.id))
      await tx.update(sessions).set({ runner: runnerId, updatedAt: now }).where(eq(sessions.id, session.id))
      return lease.epoch
    })
    if (epoch === null) return
    this.placed.set(turn.id, runnerId)
    this.#placements.set(turn.id, (this.#placements.get(turn.id) ?? 0) + 1)
    this.#host.inUse()
    const prompt = await this.#db.select({ text: messages.text }).from(messages).where(and(eq(messages.turnId, turn.id), eq(messages.role, 'human'))).limit(1)
    const message: DesignAppMessage = {
      type: 'job.request',
      job: {
        kind: 'session_turn', sessionId: session.id, turnId: turn.id, epoch,
        repository: project.repository, commit: project.headCommit!, timeoutSeconds: this.#host.turnTimeoutSeconds,
        branch: `design/session-${session.id}`, declaration: project.declaration,
        runtime: designer.runtime, model: designer.model, systemPrompt: systemPrompt(project, session),
        prompt: prompt[0]?.text || '(no message)',
        resumeSessionId: session.agentSessionId, fallbackPrompt: session.agentSessionId ? await this.#history(session.id, turn.id) : null,
        idleSeconds: WARM_SECONDS
      }
    }
    if (!this.#host.send(runnerId, message)) await this.#requeue(turn.id)
    this.#publish({ type: 'design.session', sessionId: session.id })
  }

  // The conversation so far, for a turn whose CLI session can't be resumed
  async #history(sessionId: string, turnId: string): Promise<string | null> {
    const rows = await this.#db.select().from(messages).where(eq(messages.sessionId, sessionId)).orderBy(asc(messages.createdAt))
    const earlier = rows.filter(row => row.turnId !== turnId)
    if (!earlier.length) return null
    return ['The conversation so far:', ...earlier.map(row => `${row.role === 'human' ? 'Human' : 'Designer'}: ${row.text}`)].join('\n\n')
  }

  // The turn goes back to waiting and its lease is released; the next
  // placement grants a new epoch, so the old runner is fenced out
  async #requeue(turnId: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [turn] = await tx.update(turns).set({ status: 'queued', runner: null }).where(and(eq(turns.id, turnId), inArray(turns.status, [...ON_RUNNER]))).returning({ sessionId: turns.sessionId })
      if (turn) await tx.update(leases).set({ turnId: null, runner: null, expiresAt: null }).where(and(eq(leases.sessionId, turn.sessionId), eq(leases.turnId, turnId)))
    })
    this.placed.delete(turnId)
    this.#live.delete(turnId)
    this.#host.inUse()
  }

  // Its runner went away or dropped it: a cold start elsewhere from the
  // pushed branch, up to MAX_PLACEMENTS times
  async lost(turnIds: string[], error: string): Promise<void> {
    if (!turnIds.length) return
    for (const turn of await this.#db.select().from(turns).where(and(inArray(turns.id, turnIds), inArray(turns.status, [...ON_RUNNER])))) {
      if ((this.#placements.get(turn.id) ?? 0) >= MAX_PLACEMENTS) await this.#end(turn, { status: 'failed', outcome: { kind: 'failed', summary: error } }, { role: 'designer', kind: 'error', text: error })
      else await this.#requeue(turn.id)
      this.#publish({ type: 'design.session', sessionId: turn.sessionId })
    }
  }

  async onRunner(runnerId: string): Promise<string[]> {
    return (await this.#db.select({ id: turns.id }).from(turns).where(and(eq(turns.runner, runnerId), inArray(turns.status, [...ON_RUNNER])))).map(row => row.id)
  }

  // A turn whose lease ran out without an answer is lost
  async sweep(): Promise<void> {
    const expired = await this.#db.select({ turnId: leases.turnId }).from(leases).where(and(isNotNull(leases.turnId), lt(leases.expiresAt, this.#host.now())))
    for (const { turnId } of expired) {
      const [turn] = await this.#db.select().from(turns).where(eq(turns.id, turnId!))
      if (turn) await this.#end(turn, { status: 'failed', outcome: { kind: 'failed', summary: 'The runner did not finish the turn within its time limit' } }, { role: 'designer', kind: 'error', text: 'The turn did not finish within its time limit.' })
    }
  }

  // ── runner messages ─────────────────────────────────────────────────

  // Only the runner holding the session's lease, with its current epoch,
  // for the turn the lease is for, is heard (D8, D41)
  async #current(runnerId: string, lease: Lease): Promise<TurnRow | null> {
    const [held] = await this.#db.select().from(leases).where(eq(leases.sessionId, lease.sessionId))
    if (!held || held.turnId !== lease.turnId || held.epoch !== lease.epoch || held.runner !== runnerId) {
      console.warn(`Design: refused a message from ${runnerId} for turn ${lease.turnId} at epoch ${lease.epoch}: it does not hold the session's lease`)
      return null
    }
    const [turn] = await this.#db.select().from(turns).where(and(eq(turns.id, lease.turnId), inArray(turns.status, [...ON_RUNNER])))
    return turn ?? null
  }

  // A runner's report of the session worktrees it holds replaces its last
  worktrees(runnerId: string, sessionIds: string[]): void {
    this.#worktrees.set(runnerId, new Set(sessionIds))
  }

  forgetRunner(runnerId: string): void {
    this.#worktrees.delete(runnerId)
  }

  async handle(runnerId: string, message: Exclude<DesignRunnerMessage, { type: 'job.result', result: { kind: 'catalog_build' } } | { type: 'session.worktrees' }>): Promise<void> {
    const lease = message.type === 'job.result' ? message.result as TurnResult : message
    const turn = await this.#current(runnerId, { sessionId: lease.sessionId, turnId: lease.turnId, epoch: lease.epoch })
    if (message.type === 'push.request') {
      // The commit the turn pushes is the one its preview rebuilds from, so the session can say so while it builds
      if (turn) await this.#db.update(turns).set({ commit: message.commit }).where(eq(turns.id, turn.id))
      this.#host.send(runnerId, { type: 'push.permission', sessionId: lease.sessionId, turnId: lease.turnId, epoch: lease.epoch, commit: message.commit, allowed: turn !== null })
      return
    }
    if (!turn) return
    switch (message.type) {
      case 'turn.events': {
        const live = this.#live.get(turn.id) ?? []
        live.push(...message.events)
        this.#live.set(turn.id, live)
        await this.#db.update(turns).set({ steps: sql`${turns.steps} + ${message.events.length}` }).where(eq(turns.id, turn.id))
        this.#publish({ type: 'design.turn.events', sessionId: turn.sessionId, turnId: turn.id, events: message.events })
        return
      }
      case 'turn.rebuilding':
        await this.#db.update(turns).set({ status: 'rebuilding', build: { status: 'building', seconds: null, error: null, log: null } }).where(eq(turns.id, turn.id))
        this.#publish({ type: 'design.session', sessionId: turn.sessionId })
        return
      case 'job.result':
        await this.#result(turn, message.result as TurnResult)
    }
  }

  // The turn's end: its transcript and outcome, and its bundle checked and
  // kept like a catalog bundle. A failed rebuild keeps the previous preview.
  async #result(turn: TurnRow, result: TurnResult): Promise<void> {
    const transcriptBlob = await this.#host.blobs.put(new TextEncoder().encode(JSON.stringify([...(this.#live.get(turn.id) ?? []), ...result.transcript])))
    if (result.agentSessionId) await this.#db.update(sessions).set({ agentSessionId: result.agentSessionId }).where(eq(sessions.id, turn.sessionId))
    const failed = result.outcome.kind !== 'completed'
    const reply = { role: 'designer' as const, kind: failed ? 'error' as const : 'message' as const, text: result.outcome.summary || (failed ? 'The turn ended without a result.' : 'Done.') }
    const seconds = turn.startedAt ? Math.max(0, Math.round((this.#host.now().getTime() - turn.startedAt.getTime()) / 1000)) : null
    const base = { transcriptBlob, outcome: result.outcome, commit: result.commit }
    if (!result.build) return this.#end(turn, { ...base, status: 'failed' }, reply)
    if (result.build.status === 'failed') {
      return this.#end(turn, { ...base, status: 'build_failed', build: { status: 'failed', seconds, error: result.build.error, log: result.build.log } }, reply)
    }
    const checked = this.#host.check(Buffer.from(result.build.bundle.dataBase64, 'base64'))
    if ('error' in checked) {
      return this.#end(turn, { ...base, status: 'build_failed', build: { status: 'failed', seconds, error: checked.error, log: result.build.log } }, reply)
    }
    if (!result.commit) {
      return this.#end(turn, { ...base, status: 'build_failed', build: { status: 'failed', seconds, error: 'The turn pushed no commit for its bundle', log: result.build.log } }, reply)
    }
    const [session] = await this.#db.select({ project: sessions.project }).from(sessions).where(eq(sessions.id, turn.sessionId))
    const touched = storyChanges(checked.manifest, await this.#host.catalogManifest(session!.project))
    const bundleBlob = await this.#host.blobs.put(checked.archive)
    await this.#end(turn, { ...base, status: 'built', bundleBlob, manifest: checked.manifest, touched, build: { status: 'succeeded', seconds, error: null, log: result.build.log } }, reply)
  }

  // ── reads ───────────────────────────────────────────────────────────

  async #session(id: string): Promise<SessionRow> {
    const [row] = await this.#db.select().from(sessions).where(eq(sessions.id, id)).catch(() => [])
    if (!row) throw new SessionError(404, 'not_found', 'No such session')
    return row
  }

  async #summaries(rows: SessionRow[]): Promise<DesignSessionSummary[]> {
    if (!rows.length) return []
    const ids = rows.map(row => row.id)
    const [active, latest, lastHuman, designers] = await Promise.all([
      this.#db.select({ sessionId: turns.sessionId, status: turns.status }).from(turns).where(and(inArray(turns.sessionId, ids), inArray(turns.status, [...ACTIVE]))),
      this.#db.select().from(versions).where(inArray(versions.sessionId, ids)).orderBy(desc(versions.number)),
      this.#db.select({ sessionId: messages.sessionId, at: sql<string>`max(${messages.createdAt})` }).from(messages).where(and(inArray(messages.sessionId, ids), eq(messages.role, 'human'))).groupBy(messages.sessionId),
      this.#host.factory.designers().catch(() => [] as DesignerLoad[])
    ])
    return rows.map((row) => {
      const version = latest.find(v => v.sessionId === row.id)
      const human = lastHuman.find(m => m.sessionId === row.id)?.at
      const status = active.find(t => t.sessionId === row.id)?.status as DesignSessionSummary['status'] | undefined
      return {
        id: row.id, project: row.project, title: row.title, branch: row.branch,
        designer: designers.find(d => d.id === row.designer)?.name ?? row.designer,
        status: status ?? 'idle', components: row.components,
        createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
        latestVersion: version ? { id: version.id, number: version.number, sentAt: version.sentAt.toISOString(), planSessionId: version.planSessionId } : null,
        // A message after the latest version was sent
        changedSinceVersion: !!version && !!human && new Date(human) > version.sentAt
      }
    })
  }

  async list(filter: { project?: string | undefined, componentId?: string | undefined } = {}): Promise<DesignSessionSummary[]> {
    const where = [
      filter.project ? eq(sessions.project, filter.project) : undefined,
      filter.componentId ? sql`${sessions.components} @> ${JSON.stringify([filter.componentId])}::jsonb` : undefined
    ].filter(Boolean)
    const rows = await this.#db.select().from(sessions).where(where.length ? and(...where) : undefined).orderBy(desc(sessions.updatedAt))
    return this.#summaries(rows)
  }

  // How many sessions a project has, in all and per component
  async counts(project: string): Promise<{ total: number, byComponent: Map<string, number> }> {
    const rows = await this.#db.select({ components: sessions.components }).from(sessions).where(eq(sessions.project, project))
    const byComponent = new Map<string, number>()
    for (const row of rows) for (const c of row.components) byComponent.set(c, (byComponent.get(c) ?? 0) + 1)
    return { total: rows.length, byComponent }
  }

  async detail(id: string): Promise<DesignSession> {
    const row = await this.#session(id)
    const [[summary], messageRows, turnRows, versionRows] = await Promise.all([
      this.#summaries([row]),
      this.#db.select().from(messages).where(eq(messages.sessionId, id)).orderBy(asc(messages.createdAt)),
      this.#db.select().from(turns).where(eq(turns.sessionId, id)).orderBy(asc(turns.number)),
      this.#db.select().from(versions).where(eq(versions.sessionId, id)).orderBy(asc(versions.number))
    ])
    const taskRows = versionRows.length ? await this.#db.select().from(versionTasks).where(inArray(versionTasks.versionId, versionRows.map(v => v.id))).orderBy(asc(versionTasks.ref)) : []
    const preview = [...turnRows].reverse().find(t => t.status === 'built')
    // What the preview's bundle adds or changes against the catalog, in the order turns first touched it
    const catalog = preview ? await this.#host.catalogManifest(row.project) : null
    const changes = preview?.manifest ? storyChanges(preview.manifest, catalog) : []
    const order = new Map<string, number>()
    for (const turn of turnRows) for (const t of turn.touched) if (!order.has(`${t.componentId}/${t.storyId}`)) order.set(`${t.componentId}/${t.storyId}`, order.size)
    const stories = changes
      .map((change) => {
        const component = preview!.manifest!.components.find(c => c.id === change.componentId)!
        return { ...change, componentTitle: component.title, story: component.stories.find(s => s.id === change.storyId)! }
      })
      .sort((a, b) => (order.get(`${a.componentId}/${a.storyId}`) ?? Infinity) - (order.get(`${b.componentId}/${b.storyId}`) ?? Infinity))
    const active = turnRows.find(t => (ON_RUNNER as readonly string[]).includes(t.status))
    return {
      ...summary!,
      messages: messageRows.map(m => ({ id: m.id, sessionId: m.sessionId, role: m.role, kind: m.kind, text: m.text, turnId: m.turnId, createdAt: m.createdAt.toISOString() })),
      turns: turnRows.map(toTurn),
      stories,
      preview: preview ? { turnId: preview.id, turn: preview.number, commit: preview.commit!, builtAt: (preview.endedAt ?? preview.startedAt).toISOString() } : null,
      versions: versionRows.map((v): DesignVersion => ({
        id: v.id, sessionId: v.sessionId, number: v.number, note: v.note, branch: v.branch, commit: v.commit, sentAt: v.sentAt.toISOString(),
        covers: v.covers, screenshots: v.screenshots.length, planSessionId: v.planSessionId,
        tasks: taskRows.filter(t => t.versionId === v.id).map(t => ({ ref: t.ref, title: t.title, status: t.status }))
      })),
      live: active ? this.#live.get(active.id) ?? [] : []
    }
  }

  // The bundle the session's preview serves now: its newest built turn's
  async previewBlob(id: string): Promise<{ blob: string, turnId: string } | null> {
    await this.#session(id)
    const [turn] = await this.#db.select({ id: turns.id, blob: turns.bundleBlob }).from(turns)
      .where(and(eq(turns.sessionId, id), eq(turns.status, 'built'))).orderBy(desc(turns.number)).limit(1)
    return turn?.blob ? { blob: turn.blob, turnId: turn.id } : null
  }
}

function toTurn(t: TurnRow): DesignTurn {
  return {
    id: t.id, number: t.number, status: t.status, commit: t.commit, steps: t.steps,
    startedAt: t.startedAt.toISOString(), endedAt: iso(t.endedAt), build: t.build ?? null, touched: t.touched
  }
}

// The designer's standing brief for a session turn; its own instructions
// come from the project's .corral/agents/designer.md on the runner
function systemPrompt(project: ProjectRow, session: SessionRow): string {
  const lines = [
    `You are the designer in a live Design session on ${project.repository} (D41).`,
    `Work on the branch ${session.branch}, in the project's own component story files. Commit your changes; the runner rebuilds the catalog and pushes the branch after your turn.`
  ]
  if (session.components.length) lines.push(`The session is about these components: ${session.components.join(', ')}.`)
  if (!project.declaration) lines.push('This project declares no catalog build (no corral-catalog block in .corral/agents/designer.md, CLAUDE.md or CORRAL.md). Do not guess one: report stuck and say what needs declaring.')
  else lines.push(`The catalog is built with \`${project.declaration.command}\` into ${project.declaration.folder}; stories are ${project.declaration.stories}.`)
  return lines.join('\n')
}
