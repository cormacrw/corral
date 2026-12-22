import type { CatalogManifest, DesignAppMessage, DesignJobResult, DesignStoryRef, DesignVersion } from '@corral/contracts'
import type { DesignLink, ReinsLink } from '@corral/contracts/app-links'
import type { Actor } from '@corral/core'
import { schema, type Database } from '@corral/db'
import type { BlobStore } from '@corral/db/blob-store'
import type { RunnerStatus } from '@corral/stable'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { SessionError, storyChanges } from './sessions.ts'

const { designSessions: sessions, designTurns: turns, designMessages: messages, designSessionVersions: versions, designVersionTasks: versionTasks } = schema

type FreezeResult = Extract<DesignJobResult, { kind: 'version_freeze' }>
type Screenshot = DesignStoryRef & { dataBase64: string }
type Runner = RunnerStatus['runners'][number]
type Covered = DesignStoryRef & { change: 'added' | 'changed' }

// Why a session can't be sent now (D41), for the dialog to say
export type SendBlocked = 'turn_running' | 'preview_rebuilding' | 'no_preview' | 'build_failed' | 'nothing_changed' | 'sending'

const BLOCKED: Record<SendBlocked, string> = {
  turn_running: 'The designer is still on a turn',
  preview_rebuilding: 'The preview is rebuilding',
  no_preview: 'The session has no preview to send',
  build_failed: 'The last turn\'s build failed',
  nothing_changed: 'The preview adds or changes no story',
  sending: 'This session is already being sent'
}

export interface VersionHost {
  db: Database
  blobs: BlobStore
  now(): Date
  // Runners taking `design` with a free slot, the freest first
  runners(): Runner[]
  send(runnerId: string, message: DesignAppMessage): boolean
  inUse(): void
  catalogManifest(project: string): Promise<CatalogManifest | null>
  // Opens the version's Plan session (D36); without it nothing can be sent
  reins: Pick<ReinsLink, 'startFor'> | null
  // Who opens it: the human (D11)
  owner: Actor
  freezeTimeoutSeconds: number
  // Tells Factory a version was sent, so its pins can go stale (D41)
  versionSent?: ((version: DesignVersion) => Promise<void>) | undefined
}

// A UUID (v8, name-based) from a key, as Factory derives its conversations'
export function nameId(key: string): string {
  const hex = createHash('sha256').update(`corral-design:${key}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${(0x8 | (parseInt(hex[16]!, 16) & 0x3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

// A session's versions (D41 Handoff: Send to Factory). Sending freezes the
// preview the session serves now: its bundle, branch and commit, a design.md
// from the manifest's diff against the catalog, and one screenshot per
// covered story taken on a runner. All of it is content-addressed and
// never rewritten, so later turns leave the version as sent. Then a Plan
// session opens in the session's project with the human's message.
export class DesignVersions {
  #host: VersionHost
  // Screenshot jobs on runners now, by freeze id: one slot each
  readonly placed = new Map<string, string>()
  #waiting = new Map<string, { resolve(result: FreezeResult['capture']): void, timer: NodeJS.Timeout }>()
  #sending = new Set<string>()

  constructor(host: VersionHost) {
    this.#host = host
  }

  get #db() {
    return this.#host.db
  }

  // What stops the session being sent now, if anything
  async blocked(sessionId: string): Promise<SendBlocked | null> {
    const rows = await this.#db.select({ status: turns.status }).from(turns).where(eq(turns.sessionId, sessionId)).orderBy(desc(turns.number))
    const active = rows.find(t => ['queued', 'running', 'rebuilding'].includes(t.status))
    if (active) return active.status === 'rebuilding' ? 'preview_rebuilding' : 'turn_running'
    if (!rows.some(t => t.status === 'built')) return 'no_preview'
    // A turn that built nothing (stopped, failed) leaves the preview it had
    if (rows.find(t => t.status === 'built' || t.status === 'build_failed')?.status === 'build_failed') return 'build_failed'
    return null
  }

  async send(sessionId: string, note: string): Promise<DesignVersion> {
    const [session] = await this.#db.select().from(sessions).where(eq(sessions.id, sessionId)).catch(() => [])
    if (!session) throw new SessionError(404, 'not_found', 'No such session')
    if (!this.#host.reins) throw new SessionError(409, 'no_reins', 'Design can\'t reach Reins to open the Plan session')
    if (this.#sending.has(sessionId)) throw new SessionError(409, 'sending', BLOCKED.sending)
    this.#sending.add(sessionId)
    try {
      const reason = await this.blocked(sessionId)
      if (reason) throw new SessionError(409, reason, BLOCKED[reason])
      const [preview] = await this.#db.select().from(turns).where(and(eq(turns.sessionId, sessionId), eq(turns.status, 'built'))).orderBy(desc(turns.number)).limit(1)
      const manifest = preview!.manifest!
      const catalog = await this.#host.catalogManifest(session.project)
      const covered = storyChanges(manifest, catalog)
      if (!covered.length) throw new SessionError(409, 'nothing_changed', BLOCKED.nothing_changed)
      const archive = await this.#host.blobs.get(preview!.bundleBlob!)
      if (!archive) throw new SessionError(409, 'no_preview', BLOCKED.no_preview)

      const shots = await this.#capture(covered.map(c => ({ ...c, path: storyOf(manifest, c).path })), archive)
      const screenshots = await Promise.all(covered.map(async (c) => {
        const shot = shots.find(s => s.componentId === c.componentId && s.storyId === c.storyId)!
        return { componentId: c.componentId, storyId: c.storyId, blob: await this.#host.blobs.put(Buffer.from(shot.dataBase64, 'base64')), fileName: screenshotName(c), contentType: 'image/png' }
      }))

      const [last] = await this.#db.select({ number: versions.number }).from(versions).where(eq(versions.sessionId, sessionId)).orderBy(desc(versions.number)).limit(1)
      const number = (last?.number ?? 0) + 1
      const [summary] = await this.#db.select({ text: messages.text }).from(messages)
        .where(and(eq(messages.sessionId, sessionId), eq(messages.role, 'designer'), eq(messages.kind, 'message'))).orderBy(desc(messages.createdAt)).limit(1)
      const covers = coversOf(manifest, covered)
      const spec = designSpec({ number, title: session.title, sessionId, branch: session.branch, commit: preview!.commit!, note, changes: summary?.text ?? '' }, manifest, catalog, covered)
      const specBlob = await this.#host.blobs.put(new TextEncoder().encode(spec))

      const id = nameId(`version:${sessionId}:${number}`)
      const [project] = await this.#db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.slug, session.project))
      if (!project) throw new SessionError(404, 'not_found', 'The session\'s project is not in Factory')
      const components = covers.map(c => c.title).join(', ')
      const link = `[**design v${number} of “${session.title}”**](/design/sessions/${sessionId})`
      const plan = await this.#host.reins.startFor({
        id: nameId(`version-plan:${id}`),
        projectId: project.id,
        title: `Build: ${session.title} v${number}`,
        text: [`Build ${link} (${components})`, note.trim()].filter(Boolean).join('\n\n'),
        createdBy: this.#host.owner
      })
      await this.#db.insert(versions).values({
        id, sessionId, number, branch: session.branch, commit: preview!.commit!, note: note.trim(),
        bundleBlob: preview!.bundleBlob!, specBlob, covers, screenshots, planSessionId: plan.id, sentAt: this.#host.now()
      })
      const sent = (await this.listVersions(sessionId)).find(v => v.id === id)!
      // The version stands either way; Factory's pins catch up when it next hears
      await this.#host.versionSent?.(sent).catch((error: unknown) => console.warn(`Design: could not tell Factory of ${sessionId} v${number}`, error))
      return sent
    } finally {
      this.#sending.delete(sessionId)
    }
  }

  // One screenshot per covered story, from a runner taking `design`
  async #capture(stories: (Covered & { path: string })[], archive: Uint8Array): Promise<Screenshot[]> {
    const runner = this.#host.runners()[0]
    if (!runner) throw new SessionError(409, 'no_runner', 'No runner taking design is free to take the screenshots')
    const freezeId = crypto.randomUUID()
    const timeoutSeconds = this.#host.freezeTimeoutSeconds
    const result = new Promise<FreezeResult['capture']>((resolve) => {
      const timer = setTimeout(() => resolve({ status: 'failed', error: 'The runner did not take the screenshots in time' }), timeoutSeconds * 1000 + 30_000)
      timer.unref()
      this.#waiting.set(freezeId, { resolve, timer })
    })
    this.placed.set(freezeId, runner.id)
    this.#host.inUse()
    const sent = this.#host.send(runner.id, {
      type: 'job.request',
      job: { kind: 'version_freeze', freezeId, timeoutSeconds, bundle: { dataBase64: Buffer.from(archive).toString('base64') }, stories: stories.map(s => ({ componentId: s.componentId, storyId: s.storyId, path: s.path })) }
    })
    if (!sent) this.#settle(freezeId, { status: 'failed', error: 'The runner could not be reached' })
    const capture = await result
    if (capture.status === 'failed') throw new SessionError(409, 'freeze_failed', `Taking the screenshots failed: ${capture.error}`)
    const missing = stories.find(s => !capture.screenshots.some(shot => shot.componentId === s.componentId && shot.storyId === s.storyId))
    if (missing) throw new SessionError(409, 'freeze_failed', `Taking the screenshots failed: none of ${missing.componentId}/${missing.storyId}`)
    return capture.screenshots
  }

  #settle(freezeId: string, capture: FreezeResult['capture']): void {
    const waiting = this.#waiting.get(freezeId)
    this.#waiting.delete(freezeId)
    if (this.placed.delete(freezeId)) this.#host.inUse()
    if (!waiting) return
    clearTimeout(waiting.timer)
    waiting.resolve(capture)
  }

  // Only the runner the job was given to is heard
  result(runnerId: string, result: FreezeResult): void {
    if (this.placed.get(result.freezeId) !== runnerId) {
      console.warn(`Design: refused screenshots from ${runnerId} for ${result.freezeId}: it was not given that job`)
      return
    }
    this.#settle(result.freezeId, result.capture)
  }

  // Its runner went away or no longer has it: the send fails, leaving no version
  lost(runnerId: string, active: string[] | null, error: string): void {
    for (const [freezeId, runner] of this.placed) {
      if (runner === runnerId && !active?.includes(freezeId)) this.#settle(freezeId, { status: 'failed', error })
    }
  }

  // ── reads (DesignLink) ──────────────────────────────────────────────

  async listVersions(sessionId: string): Promise<DesignVersion[]> {
    const rows = await this.#db.select().from(versions).where(eq(versions.sessionId, sessionId)).orderBy(asc(versions.number))
    const [session] = rows.length ? await this.#db.select({ title: sessions.title }).from(sessions).where(eq(sessions.id, sessionId)) : []
    const tasks = rows.length ? await this.#db.select().from(versionTasks).where(inArray(versionTasks.versionId, rows.map(r => r.id))).orderBy(asc(versionTasks.ref)) : []
    return rows.map(v => ({
      id: v.id, sessionId: v.sessionId, sessionTitle: session?.title, number: v.number, note: v.note, branch: v.branch, commit: v.commit, sentAt: v.sentAt.toISOString(),
      covers: v.covers, screenshots: v.screenshots.length, planSessionId: v.planSessionId,
      tasks: tasks.filter(t => t.versionId === v.id).map(t => ({ ref: t.ref, title: t.title, status: t.status }))
    }))
  }

  async getVersion(sessionId: string, number?: number): ReturnType<DesignLink['getVersion']> {
    const all = await this.listVersions(sessionId).catch(() => [])
    const version = number === undefined ? all.at(-1) : all.find(v => v.number === number)
    if (!version) throw new SessionError(404, 'not_found', 'No such version')
    const [row] = await this.#db.select().from(versions).where(eq(versions.id, version.id))
    const read = async (blob: string) => {
      const data = await this.#host.blobs.get(blob)
      if (!data) throw new Error(`Design: blob ${blob} of version ${version.id} is missing`)
      return data
    }
    return {
      version,
      spec: new TextDecoder().decode(await read(row!.specBlob)),
      bundle: { dataBase64: Buffer.from(await read(row!.bundleBlob)).toString('base64') },
      screenshots: await Promise.all(row!.screenshots.map(async s => ({ componentId: s.componentId, storyId: s.storyId, fileName: s.fileName, contentType: s.contentType, dataBase64: Buffer.from(await read(s.blob)).toString('base64') })))
    }
  }

  async buildTasks(versionId: string, tasks: DesignVersion['tasks']): Promise<void> {
    const [version] = await this.#db.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).catch(() => [])
    if (!version) throw new SessionError(404, 'not_found', 'No such version')
    await this.#db.transaction(async (tx) => {
      await tx.delete(versionTasks).where(eq(versionTasks.versionId, versionId))
      if (tasks.length) await tx.insert(versionTasks).values(tasks.map(t => ({ versionId, ref: t.ref, title: t.title, status: t.status, updatedAt: this.#host.now() })))
    })
  }

  // The session version each task ref was pinned to, for a component's origin
  async pinnedTo(refs: string[]): Promise<Map<string, { sessionId: string, sessionTitle: string, number: number }>> {
    if (!refs.length) return new Map()
    const rows = await this.#db.select({ ref: versionTasks.ref, sessionId: versions.sessionId, sessionTitle: sessions.title, number: versions.number })
      .from(versionTasks).innerJoin(versions, eq(versions.id, versionTasks.versionId)).innerJoin(sessions, eq(sessions.id, versions.sessionId))
      .where(inArray(versionTasks.ref, refs)).orderBy(asc(versions.sentAt))
    return new Map(rows.map(r => [r.ref, { sessionId: r.sessionId, sessionTitle: r.sessionTitle, number: r.number }]))
  }
}

function storyOf(manifest: CatalogManifest, ref: DesignStoryRef) {
  return manifest.components.find(c => c.id === ref.componentId)!.stories.find(s => s.id === ref.storyId)!
}

const screenshotName = (ref: DesignStoryRef) => `${ref.componentId}--${ref.storyId}.png`

// The components and stories a version covers, in manifest order
function coversOf(manifest: CatalogManifest, covered: Covered[]): DesignVersion['covers'] {
  return manifest.components
    .filter(c => covered.some(x => x.componentId === c.id))
    .map(c => ({ componentId: c.id, title: c.title, stories: c.stories.filter(s => covered.some(x => x.componentId === c.id && x.storyId === s.id)).map(s => ({ id: s.id, title: s.title })) }))
}

// The version's design.md (D41): what a build task reads to build it. Each
// covered component and story by its stable id, added or changed, with the
// designer's own account of the changes, the component's notes and props
// (its interactions), and each story's props (the mock data's shape).
export function designSpec(
  version: { number: number, title: string, sessionId: string, branch: string, commit: string, note: string, changes: string },
  manifest: CatalogManifest, catalog: CatalogManifest | null, covered: Covered[]
): string {
  const lines = [
    `# Design v${version.number}: ${version.title}`,
    '',
    `Session \`${version.sessionId}\`, branch \`${version.branch}\` at \`${version.commit}\`.`,
    ''
  ]
  if (version.note.trim()) lines.push('## Note', '', version.note.trim(), '')
  lines.push('## Changes', '', version.changes.trim() || '(The designer left no summary.)', '')
  for (const component of manifest.components) {
    const stories = covered.filter(c => c.componentId === component.id)
    if (!stories.length) continue
    const added = !catalog?.components.some(c => c.id === component.id)
    lines.push(`## ${component.title} (\`${component.id}\`): ${added ? 'added' : 'changed'}`, '', `Source: \`${component.source}\`. Group: ${component.group || '(none)'}.`, '')
    if (component.notes.trim()) lines.push('### Interactions and notes', '', component.notes.trim(), '')
    if (component.props.length) {
      lines.push('### Props', '', '| Name | Type | Default | Description |', '| --- | --- | --- | --- |')
      const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
      for (const p of component.props) lines.push(`| \`${cell(p.name)}\` | \`${cell(p.type)}\` | ${p.default === null ? '' : `\`${cell(p.default)}\``} | ${cell(p.description)} |`)
      lines.push('')
    }
    for (const ref of stories) {
      const story = storyOf(manifest, ref)
      lines.push(
        `### Story ${story.title} (\`${component.id}/${story.id}\`): ${ref.change}`, '',
        `Viewer: \`${story.path}\`. Screenshot: \`screenshots/${screenshotName(ref)}\`.`, '',
        'Mock data:', '', '```json', JSON.stringify(story.props, null, 2), '```', ''
      )
    }
  }
  return lines.join('\n')
}
