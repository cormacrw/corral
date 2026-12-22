import type { DesignForAgent, DesignVersion, TaskDesignVersion } from '@corral/contracts'
import { BUNDLE_CSP, BUNDLE_HEADERS, BundleError, bundleContentType, bundlePath, designPreviewUrl, isUuid, taskRef, unpackBundle, type TaskEvent } from '@corral/core'
import { schema, type Executor, type TaskRow } from '@corral/db'
import type { DesignLink } from '@corral/contracts/app-links'
import { and, desc, eq, inArray, isNotNull, max, sql } from 'drizzle-orm'
import { IMMUTABLE_CACHE, type BlobStore } from './blob-store.ts'
import { ApiFailure } from './errors.ts'
import { findTaskByRef } from './task-rows.ts'

const { designSessionHeads, designVersions, runs, taskDesignPins, tasks } = schema

// D20's prototypes and D41's catalogs are served by the same rules (core's
// bundle.ts); a version's files never change, so they cache for good
export { bundleContentType }
export const DESIGN_BUNDLE_CSP = BUNDLE_CSP
export const DESIGN_BUNDLE_HEADERS = { ...BUNDLE_HEADERS, 'cache-control': IMMUTABLE_CACHE }

// Unpacked bundles by blob hash, oldest use first. Bundles are immutable, so
// entries never go stale. The cache holds the load, so the assets of one page
// share a single unpack, and is bounded by what's unpacked; the newest bundle
// stays even over the bound, as its page is still asking for it.
const MAX_CACHED_BYTES = 64 * 1024 * 1024
const unpacked = new Map<string, { files: Promise<Map<string, Uint8Array> | null>, bytes: number }>()

function loadBundle(blobs: BlobStore, hash: string): Promise<Map<string, Uint8Array> | null> {
  const cached = unpacked.get(hash)
  if (cached) {
    unpacked.delete(hash)
    unpacked.set(hash, cached)
    return cached.files
  }
  const entry = { files: unpackBlob(blobs, hash), bytes: 0 }
  unpacked.set(hash, entry)
  void entry.files.then((files) => {
    // Nothing to keep: the next request tries again
    if (!files) {
      unpacked.delete(hash)
      return
    }
    entry.bytes = [...files.values()].reduce((total, data) => total + data.byteLength, 0)
    let total = [...unpacked.values()].reduce((sum, e) => sum + e.bytes, 0)
    for (const [key, { bytes }] of unpacked) {
      if (total <= MAX_CACHED_BYTES || unpacked.size === 1) break
      if (key === hash) continue
      if (bytes > 0) {
        unpacked.delete(key)
        total -= bytes
      }
    }
  }, () => unpacked.delete(hash))
  return entry.files
}

async function unpackBlob(blobs: BlobStore, hash: string): Promise<Map<string, Uint8Array> | null> {
  const archive = await blobs.get(hash)
  if (!archive) return null
  try {
    return unpackBundle(archive)
  } catch (error) {
    if (error instanceof BundleError) return null
    throw error
  }
}

// One file of a design version's bundle, for GET /designs/:versionId/files/*.
// `rawPath` is the request path after `files/`, still percent-encoded, so
// an encoded `..` or slash is caught too.
export async function readDesignFile(db: Executor, blobs: BlobStore, versionId: string, rawPath: string): Promise<{ data: Uint8Array, type: string } | null> {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    decoded = '\0'
  }
  const path = bundlePath(decoded)
  if (!path) {
    throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['path'], message: 'Use a relative path inside the bundle' }] })
  }
  if (!isUuid(versionId)) return null
  const [row] = await db.select({ blob: designVersions.bundleBlob }).from(designVersions).where(eq(designVersions.id, versionId))
  if (!row) return null
  const data = (await loadBundle(blobs, row.blob))?.get(path)
  return data ? { data, type: bundleContentType(path) } : null
}

export class DesignNotFound extends Error {}

// Reads a design version by the ref of its design task, or of a build task
// pinned to one. With no version, a design task gives its latest version and
// a build task its pinned one. Only this project's tasks are read.
export async function readDesign(db: Executor, blobs: BlobStore, project: { id: string, prefix: string }, ref: string, version?: number, link?: DesignLink | null): Promise<DesignForAgent> {
  const task = await findTaskByRef(db, project, ref)

  let designTaskId = task.id
  let pinnedScreens: string[] | null = null
  let wanted = version
  if (task.type !== 'design') {
    const [session] = await db.select({ sessionId: taskDesignPins.sessionId, version: taskDesignPins.sessionVersion, components: taskDesignPins.components }).from(taskDesignPins)
      .where(and(eq(taskDesignPins.taskId, task.id), isNotNull(taskDesignPins.sessionId)))
    if (session) return readSessionVersion(link, session.sessionId!, version ?? session.version!, session.components)
    const [pin] = await db.select({ screens: taskDesignPins.screens, taskId: designVersions.taskId, version: designVersions.version }).from(taskDesignPins)
      .innerJoin(designVersions, eq(designVersions.id, taskDesignPins.designVersionId)).where(eq(taskDesignPins.taskId, task.id))
    if (!pin) throw new DesignNotFound(`${ref} is neither a design task nor pinned to a design`)
    designTaskId = pin.taskId
    pinnedScreens = pin.screens
    wanted ??= pin.version
  }

  const [row] = await db.select().from(designVersions)
    .where(and(eq(designVersions.taskId, designTaskId), wanted === undefined ? undefined : eq(designVersions.version, wanted)))
    .orderBy(desc(designVersions.version)).limit(1)
  if (!row) throw new DesignNotFound(wanted === undefined ? `${ref} has no design versions yet` : `${ref} has no design version v${wanted}`)
  const [designTask] = designTaskId === task.id ? [task] : await db.select().from(tasks).where(eq(tasks.id, designTaskId))

  const read = async (hash: string, what: string) => {
    const data = await blobs.get(hash)
    if (!data) throw new DesignNotFound(`The ${what} of design v${row.version} is missing from the blob store`)
    return Buffer.from(data)
  }
  const [specBuf, screenshots, bundleBuf] = await Promise.all([
    read(row.specBlob, 'spec'),
    Promise.all(row.screenshots.map(async s => ({ fileName: s.fileName, contentType: s.contentType, dataBase64: (await read(s.blob, `screenshot ${s.fileName}`)).toString('base64') }))),
    read(row.bundleBlob, 'bundle')
  ])
  return {
    taskRef: taskRef(project.prefix, designTask!.number),
    session: null,
    pinnedStories: null,
    title: designTask!.title,
    version: row.version,
    status: row.status,
    branch: row.branch,
    commitSha: row.commitSha,
    spec: specBuf.toString('utf8'),
    pinnedScreens,
    screenshots,
    bundle: { dataBase64: bundleBuf.toString('base64') }
  }
}

// A Design session's component version (D41), read through DesignLink in
// the shape of a design task's version: the components and stories in
// place of screens, all it covers or the ones a build task is pinned to.
// Sent versions are the human's to send, so they read as approved.
export async function readSessionVersion(link: DesignLink | null | undefined, sessionId: string, version?: number, pinned?: { componentId: string, storyIds: string[] }[]): Promise<DesignForAgent> {
  if (!link) throw new DesignNotFound('Design is not available, so its session versions can\'t be read')
  const read = await link.getVersion(sessionId, version).catch((error: unknown) => {
    if (error instanceof Error && 'status' in error && error.status === 404) throw new DesignNotFound(version === undefined ? `Session ${sessionId} has no sent versions` : `Session ${sessionId} has no version v${version}`)
    throw error
  })
  const title = read.version.sessionTitle ?? `Design session ${sessionId}`
  return {
    taskRef: null,
    session: { id: sessionId, title },
    title,
    version: read.version.number,
    status: 'approved',
    branch: read.version.branch,
    commitSha: read.version.commit,
    spec: read.spec,
    pinnedScreens: null,
    pinnedStories: pinned ?? read.version.covers.map(c => ({ componentId: c.componentId, storyIds: c.stories.map(s => s.id) })),
    screenshots: read.screenshots.map(s => ({ fileName: s.fileName, contentType: s.contentType, dataBase64: s.dataBase64 })),
    bundle: read.bundle
  }
}

// Why a tar can't be a design bundle, or null when it can: it must be a sound
// archive with index.html at its root (D20), so the preview can serve it on
// its own. The bundle is untrusted, so this reads it in memory.
export function bundleProblem(archive: Uint8Array): string | null {
  try {
    if (unpackBundle(archive).has('index.html')) return null
    return 'The bundle has no index.html at its root. Pass the folder that holds index.html and its assets, with relative paths.'
  } catch (error) {
    if (error instanceof BundleError) return `The bundle is not a valid tar archive. ${error.message}.`
    throw error
  }
}

// A design task's versions for the design view (D20), newest first. The
// spec comes inline; the bundle and screenshots by URL.
export async function listDesignVersions(db: Executor, blobs: BlobStore, taskId: string): Promise<TaskDesignVersion[]> {
  const rows = await db.select().from(designVersions).where(eq(designVersions.taskId, taskId)).orderBy(desc(designVersions.version))
  return Promise.all(rows.map(async row => ({
    id: row.id,
    version: row.version,
    status: row.status,
    branch: row.branch,
    commitSha: row.commitSha,
    spec: Buffer.from(await blobs.get(row.specBlob) ?? new Uint8Array()).toString('utf8'),
    screenshots: row.screenshots.map((s, i) => ({ fileName: s.fileName, url: `/api/designs/${row.id}/screenshots/${i}` })),
    previewUrl: designPreviewUrl(row.id),
    feedback: row.feedback,
    planSessionId: row.planSessionId,
    createdAt: row.createdAt.toISOString()
  })))
}

// One of a version's screenshots. They're the agent's files, so they get
// the bundle's sandbox headers too (an SVG can carry script).
export async function readDesignScreenshot(db: Executor, blobs: BlobStore, versionId: string, index: number): Promise<{ data: Uint8Array, type: string } | null> {
  if (!isUuid(versionId) || !Number.isInteger(index) || index < 0) return null
  const [row] = await db.select({ screenshots: designVersions.screenshots }).from(designVersions).where(eq(designVersions.id, versionId))
  const shot = row?.screenshots[index]
  const data = shot ? await blobs.get(shot.blob) : null
  return shot && data ? { data, type: shot.contentType || bundleContentType(shot.fileName) } : null
}

// D20: a design version sent back, by the reviewer or the human, is kept
// unchanged except for its status; the next submission is a new version.
// Called with the transition that sends it back.
export async function sendBackDesignVersion(tx: Executor, task: Pick<TaskRow, 'id' | 'type'>, event: TaskEvent): Promise<void> {
  if (task.type !== 'design' || (event.type !== 'changes_requested' && event.type !== 'human_request_changes')) return
  const [latest] = await tx.select({ id: designVersions.id }).from(designVersions)
    .where(and(eq(designVersions.taskId, task.id), eq(designVersions.status, 'submitted'))).orderBy(desc(designVersions.version)).limit(1)
  if (!latest) return
  await tx.update(designVersions).set({ status: 'changes_requested', ...(event.type === 'human_request_changes' && event.feedback && { feedback: event.feedback }), updatedAt: new Date() })
    .where(eq(designVersions.id, latest.id))
}

// What decides whether pins are stale (D20): each design's latest approved
// version, and which of the tasks have had a run
export async function pinStaleness(db: Executor, designTaskIds: string[], taskIds: string[]): Promise<{ latestApproved: Map<string, number>, started: Set<string> }> {
  const latestApproved = new Map<string, number>()
  const started = new Set<string>()
  if (designTaskIds.length === 0) return { latestApproved, started }
  const [approved, ran] = await Promise.all([
    db.select({ taskId: designVersions.taskId, version: max(designVersions.version) }).from(designVersions)
      .where(and(inArray(designVersions.taskId, [...new Set(designTaskIds)]), eq(designVersions.status, 'approved'))).groupBy(designVersions.taskId),
    taskIds.length > 0
      ? db.selectDistinct({ taskId: runs.taskId }).from(runs).where(inArray(runs.taskId, taskIds))
      : []
  ])
  for (const a of approved) if (a.version !== null) latestApproved.set(a.taskId, a.version)
  for (const r of ran) if (r.taskId) started.add(r.taskId)
  return { latestApproved, started }
}

// What Factory knows of a Design session (D41), recorded from the versions
// Design gives it: when a task pins one, and when Design sends a new one.
// The newest version only moves forward, so a late report can't unflag a pin.
export async function recordSessionHead(db: Executor, sessionId: string, versions: Pick<DesignVersion, 'number' | 'sessionTitle' | 'covers'>[]): Promise<void> {
  const latest = versions.reduce((n, v) => Math.max(n, v.number), 0)
  if (latest === 0) return
  const components = [...new Map(versions.flatMap(v => v.covers.map(c => [c.componentId, { componentId: c.componentId, title: c.title }] as const))).values()]
  const title = versions.findLast(v => v.sessionTitle)?.sessionTitle ?? 'Design session'
  const [known] = await db.select().from(designSessionHeads).where(eq(designSessionHeads.sessionId, sessionId))
  const merged = [...new Map([...known?.components ?? [], ...components].map(c => [c.componentId, c])).values()]
  await db.insert(designSessionHeads).values({ sessionId, title, latestVersion: latest, components: merged })
    .onConflictDoUpdate({ target: designSessionHeads.sessionId, set: { title, latestVersion: sql`greatest(${designSessionHeads.latestVersion}, ${latest})`, components: merged, updatedAt: new Date() } })
}

// The tasks' pins to Design session versions (D41), with their sessions as
// Factory last heard of them: task views never wait on Design
export async function sessionPins(db: Executor, taskIds: string[]) {
  const pins = taskIds.length ? await db.select().from(taskDesignPins).where(and(inArray(taskDesignPins.taskId, taskIds), isNotNull(taskDesignPins.sessionId))) : []
  if (!pins.length) return { pins, sessions: new Map<string, typeof designSessionHeads.$inferSelect>(), started: new Set<string>() }
  const [heads, ran] = await Promise.all([
    db.select().from(designSessionHeads).where(inArray(designSessionHeads.sessionId, [...new Set(pins.map(p => p.sessionId!))])),
    db.selectDistinct({ taskId: runs.taskId }).from(runs).where(inArray(runs.taskId, pins.map(p => p.taskId)))
  ])
  return { pins, sessions: new Map(heads.map(h => [h.sessionId, h])), started: new Set(ran.flatMap(r => r.taskId ? [r.taskId] : [])) }
}

// The tasks' design pins, with what decides whether each is stale (D20)
export async function designPins(db: Executor, taskIds: string[]) {
  const pins = await db
    .select({ taskId: taskDesignPins.taskId, screens: taskDesignPins.screens, version: designVersions.version, designTaskId: designVersions.taskId, number: tasks.number })
    .from(taskDesignPins)
    .innerJoin(designVersions, eq(designVersions.id, taskDesignPins.designVersionId))
    .innerJoin(tasks, eq(tasks.id, designVersions.taskId))
    .where(inArray(taskDesignPins.taskId, taskIds))
  const { latestApproved, started } = await pinStaleness(db, pins.map(p => p.designTaskId), pins.map(p => p.taskId))
  return { pins, latestApproved, started }
}

// What a pin row holds: a design task's version and screens (D20), or a
// Design session's version and its components and stories (D41)
export interface PinRow {
  designVersionId: string | null
  screens: string[]
  sessionId?: string | null
  sessionVersionId?: string | null
  sessionVersion?: number | null
  components?: { componentId: string, storyIds: string[] }[]
  sessionBranch?: string | null
  sessionCommit?: string | null
}

// Pins a build task to a design version and its screens (D20), or a
// session's version and its stories (D41), or unpins it
export async function setDesignPin(db: Executor, taskId: string, pin: PinRow | null): Promise<void> {
  if (!pin) {
    await db.delete(taskDesignPins).where(eq(taskDesignPins.taskId, taskId))
    return
  }
  const row = { designVersionId: pin.designVersionId, screens: pin.screens, sessionId: pin.sessionId ?? null, sessionVersionId: pin.sessionVersionId ?? null, sessionVersion: pin.sessionVersion ?? null, components: pin.components ?? [], sessionBranch: pin.sessionBranch ?? null, sessionCommit: pin.sessionCommit ?? null }
  await db.insert(taskDesignPins).values({ taskId, ...row })
    .onConflictDoUpdate({ target: taskDesignPins.taskId, set: { ...row, updatedAt: new Date() } })
}
