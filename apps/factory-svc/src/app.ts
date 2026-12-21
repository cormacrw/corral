import {
  imageTooLarge,
  THUMBNAIL_MAX_BYTES,
  clientPerfInput,
  CLIENT_PERF_MAX_BYTES,
  ATTACHMENT_MAX_BYTES,
  AVATAR_MAX_BYTES,
  SSE_HEARTBEAT_MS,
  FACTORY_ENDPOINTS,
  type ApiErrorBody,
  type ServerEvent
} from '@corral/contracts'
import type { Actor } from '@corral/core'
import type { Database } from '@corral/db'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { registerEndpoints } from '@corral/contracts/endpoint-routes'
import { apiTiming, type PerformanceSamples } from './performance.ts'
import { ApiFailure, fromDatabaseError, notFound, requireHuman } from './errors.ts'
import type { EmbeddedApp } from '@corral/stable/embed'
import type { EmbeddedGateway, EmbeddedReins } from './embeds.ts'
import type { McpTokens } from '@corral/mcp-tokens'
import { checkThumbnail, readThumbnail, thumbnailHash } from './thumbnails.ts'
import { byteRange } from './byte-range.ts'
import { createAttachment, readAttachment } from './attachments.ts'
import { recordDeployment, updateDeploymentInbox, type ReleaseNotes } from './deployments.ts'
import { flowMetrics, workspaceFlow } from './flow-metrics.ts'
import { DESIGN_BUNDLE_HEADERS, listDesignVersions, readDesignFile, readDesignScreenshot } from './designs.ts'
import { checkAvatar, getProfile, readAvatar } from './avatars.ts'
import { getDeliveryReview } from './delivery-review.ts'
import { deliveryHistory, getDelivery, listDeliveryHistory, listDeliveries } from './deliveries.ts'
import type { EventBus } from './events.ts'
import { loadInbox, markInboxRead, updatePmMessage } from './inbox.ts'
import type { GitHubClient } from './github.ts'
import { listPullRequests, readPullRequest } from './pull-requests.ts'
import { findProjectBySlug, listProjects, toProject } from './projects.ts'
import { blobVersion, IMMUTABLE_CACHE, type BlobHandle, type BlobStore } from './blob-store.ts'
import { evidenceHeaders } from './evidence-file.ts'
import type { Orchestrator } from './orchestrator.ts'
import type { RunnerHub } from './runner-hub.ts'
import { PullRequestGuides } from './pull-request-guides.ts'
import { getRun, listAgents, listReviews, taskEvidence, listRuns, readEvidenceFile, readRunTranscript } from './runs.ts'
import type { Transcripts } from './transcripts.ts'
import { checkRepository, detectClis, RepoCatalog } from './setup.ts'
import { listComments } from './comments.ts'
import { findTaskId, taskAndProjectByRef } from './task-rows.ts'
import { listHistory } from './audit.ts'
import { listTasks, loadTask } from './task-views.ts'

// The request path exactly as the client sent it, without the query. The
// Node adapter resolves `..` in the URL before routing, so this reads the
// raw request line when there is one.
function rawPath(c: Context): string {
  const incoming = (c.env as { incoming?: { url?: string } } | undefined)?.incoming?.url
  const path = incoming ?? c.req.url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '')
  const end = path.search(/[?#]/)
  return end === -1 ? path : path.slice(0, end)
}

// Bytes the response only reads, so they needn't be copied for it
const bytes = (data: Uint8Array) => data as Uint8Array<ArrayBuffer>

function serveBlob(c: Context, file: BlobHandle, headers: Record<string, string>) {
  const { size } = file
  const range = byteRange(c.req.header('range'), size)
  if (range === 'unsatisfiable') return c.body(null, 416, { ...headers, 'content-range': `bytes */${size}`, 'content-length': '0' })
  if (range) {
    const { start, end } = range
    return c.body(file.stream(start, end), 206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) })
  }
  return c.body(file.stream(), 200, { ...headers, 'content-length': String(size) })
}

function matchesEtag(header: string | undefined, etag: string): boolean {
  return header?.split(',').some(tag => ['*', etag].includes(tag.trim().replace(/^W\//, ''))) ?? false
}

const DESIGN_FILES = /^\/api\/designs\/([^/]*)\/files\/(.*)$/s

export interface AppDeps {
  performance: PerformanceSamples
  db: Database
  events: EventBus
  // Who web requests act as (see ensureOwner in bootstrap.ts)
  actor: Actor
  runner: RunnerHub
  orchestrator: Orchestrator
  github: GitHubClient
  blobs: BlobStore
  transcripts: Transcripts
  releaseNotes: ReleaseNotes
  repos?: RepoCatalog
  guides?: PullRequestGuides
  // Reins (D36) and Library (D38) in this process, when they're embedded
  reins: EmbeddedReins | null
  library: EmbeddedApp | null
  design: EmbeddedApp | null
  // Tokens for agents outside Corral, and the gateway they connect to (D37)
  mcp: McpTokens
  gateway: Pick<EmbeddedGateway, 'handle'> | null
}

const taskNumber = (value: string) => {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) throw new ApiFailure(404, { code: 'not_found' })
  return number
}

export function createApp({ db, events, actor, runner, orchestrator, github, blobs, transcripts, releaseNotes, performance, reins, mcp, repos: sharedRepos, guides: sharedGuides }: AppDeps) {
  const repos = sharedRepos ?? new RepoCatalog(db, runner)
  const guides = sharedGuides ?? new PullRequestGuides({ db, github, runner })

  // The single human (D1 POC); hosting will take this from the session
  const ownerId = () => {
    requireHuman(actor, notFound)
    return actor.userId
  }
  // Cache forever only when `?v=` matches the current content hash; otherwise
  // revalidate via ETag so an unversioned URL never pins a stale avatar.
  const serveAvatar = (c: Context, avatar: { data: Uint8Array, type: string, blob: string } | null) => {
    if (!avatar) throw new ApiFailure(404, { code: 'not_found' })
    const version = blobVersion(avatar.blob)
    const versioned = c.req.query('v') === version
    const etag = `"${avatar.blob}"`
    const cacheControl = versioned ? IMMUTABLE_CACHE : 'private, no-cache'
    if (!versioned && matchesEtag(c.req.header('if-none-match'), etag)) {
      return c.body(null, 304, { 'cache-control': cacheControl, etag })
    }
    return c.body(bytes(avatar.data), 200, {
      'content-type': avatar.type,
      'cache-control': cacheControl,
      etag,
      'x-content-type-options': 'nosniff'
    })
  }
  const avatarBodyLimit = bodyLimit({
    maxSize: AVATAR_MAX_BYTES,
    onError: c => c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: [{ path: ['avatar'], message: imageTooLarge(AVATAR_MAX_BYTES) }] } }, 413)
  })

  const thumbnailBodyLimit = bodyLimit({
    // Bound parsing memory, including a small multipart envelope.
    maxSize: THUMBNAIL_MAX_BYTES + 64 * 1024,
    onError: c => c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: [{ path: ['file'], message: imageTooLarge(THUMBNAIL_MAX_BYTES) }] } }, 413)
  })

  const attachmentBodyLimit = bodyLimit({
    maxSize: ATTACHMENT_MAX_BYTES,
    onError: c => c.json<ApiErrorBody>({ error: { code: 'invalid_input', issues: [{ path: ['file'], message: imageTooLarge(ATTACHMENT_MAX_BYTES) }] } }, 413)
  })

  const taskIdOf = async (params: { slug: string, number: string }) =>
    findTaskId(db, (await findProjectBySlug(db, params.slug)).id, taskNumber(params.number))

  const app = new Hono()
    .basePath('/api')
    .use('*', apiTiming(performance))
    .onError((error, c) => {
      const failure = error instanceof ApiFailure ? error : fromDatabaseError(error)
      if (failure) return c.json<ApiErrorBody>({ error: failure.body }, failure.status)
      console.error(error)
      return c.json({ error: { code: 'internal' } }, 500)
    })

    // A design version's prototype (D20): untrusted HTML, served only with
    // the sandbox CSP so it runs in an opaque origin. Matched on the raw path
    // ahead of every route, so `..` and encoded slashes are refused as sent
    // instead of resolving to some other route.
    .use('*', async (c, next) => {
      const match = c.req.method === 'GET' ? DESIGN_FILES.exec(rawPath(c)) : null
      if (!match) return next()
      c.set('performanceRoute', '/api/designs/:versionId/files/*')
      const file = await readDesignFile(db, blobs, match[1]!, match[2]!)
      if (!file) throw new ApiFailure(404, { code: 'not_found' })
      return c.body(bytes(file.data), 200, { ...DESIGN_BUNDLE_HEADERS, 'content-type': file.type })
    })

  registerEndpoints(app, FACTORY_ENDPOINTS, {
    'POST /perf/client': {
      use: [bodyLimit({ maxSize: CLIENT_PERF_MAX_BYTES, onError: c => c.json({ error: { code: 'invalid_input' } }, 400) })],
      handle: async (_, c) => {
        // Parse text as well as application/json: sendBeacon can use either.
        const input = clientPerfInput.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: { code: 'invalid_input' } }, 400)
        const createdAt = new Date()
        for (const sample of input.data.samples) {
          performance.record({ kind: 'page', name: sample.name, metric: sample.metric,
            durationMs: sample.value, sessionId: input.data.sessionId, createdAt })
        }
      }
    },
    'GET /perf/summary': ({ query }) => performance.summary(query.window),
    'GET /health': () => ({ ok: true }),

    'POST /runners/:runnerId/update': ({ params }) => runner.drain(params.runnerId, true),
    'GET /runner': () => runner.status(),

    'GET /setup/repos': ({ query }) => repos.list(query.refresh),
    'POST /setup/check-repo': ({ body }) => checkRepository(db, runner, body.repository),
    'GET /setup/clis': () => detectClis(runner),

    'GET /projects': () => listProjects(db),
    'POST /projects': ({ body }) => orchestrator.commands.createProject(body, actor),
    'GET /projects/:slug': async ({ params }) => toProject(await findProjectBySlug(db, params.slug)),
    'GET /projects/:slug/metrics/flow': async ({ params, query }) => flowMetrics(db, await findProjectBySlug(db, params.slug), query.window),
    'GET /metrics/flow': ({ query }) => workspaceFlow(db, query.window),
    'PUT /projects/:slug/thumbnail': {
      use: [thumbnailBodyLimit],
      handle: async ({ params }, c) => {
        const project = await findProjectBySlug(db, params.slug)
        const invalid = () => new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['file'], message: 'Provide a multipart file image' }] })
        const form = await c.req.formData().catch(() => {
          throw invalid()
        })
        const files = form.getAll('file')
        const file = files[0]
        if (files.length !== 1 || !(file instanceof File)) throw invalid()
        const data = new Uint8Array(await file.arrayBuffer())
        checkThumbnail(data, file.type)
        return orchestrator.commands.setProjectThumbnail(project, await blobs.put(data), actor)
      }
    },
    'GET /projects/:slug/thumbnail': async ({ params }, c) => {
      const hash = await thumbnailHash(db, params.slug, c.req.query('v'))
      if (!hash) throw new ApiFailure(404, { code: 'not_found' })
      // The hash is the content, so a revalidation needn't read the blob
      const validators = { 'cache-control': 'private, no-cache', 'etag': `"${hash}"` }
      if (matchesEtag(c.req.header('if-none-match'), validators.etag)) return c.body(null, 304, validators)
      const file = await readThumbnail(blobs, hash)
      if (!file) throw new ApiFailure(404, { code: 'not_found' })
      return c.body(bytes(file.data), 200, { ...validators, 'content-type': file.type, 'x-content-type-options': 'nosniff' })
    },
    'DELETE /projects/:slug/thumbnail': async ({ params }) => orchestrator.commands.setProjectThumbnail(await findProjectBySlug(db, params.slug), null, actor),
    'PATCH /projects/:slug': async ({ params, body }) => orchestrator.commands.patchProject(await findProjectBySlug(db, params.slug), body, actor),
    'GET /tasks/:ref': async ({ params }) => {
      const found = await taskAndProjectByRef(db, params.ref)
      if (!found) throw notFound()
      return loadTask(db, found.task.id)
    },
    'DELETE /projects/:slug': async ({ params, body }) => {
      const project = await findProjectBySlug(db, params.slug)
      if (body.confirm !== project.name) {
        throw new ApiFailure(400, { code: 'invalid_input', issues: [{ path: ['confirm'], message: 'Type the project name to remove it' }] })
      }
      await orchestrator.human.deleteProject(project.id, actor)
    },
    'GET /projects/:slug/deliveries': async ({ params }) => listDeliveries(db, await findProjectBySlug(db, params.slug)),
    'GET /projects/:slug/drafts': async ({ params }) => orchestrator.proposals.listDrafts((await findProjectBySlug(db, params.slug)).id),

    'POST /deliveries/:id/review': ({ params, body }) => orchestrator.deliveryPrs.humanAction(params.id, body, actor),
    'POST /deliveries/:id/sync/retry': ({ params }) => orchestrator.deliveryPrs.retrySync(params.id, actor),
    'GET /deliveries/:id/activity': ({ params }) => listDeliveryHistory(db, params.id),
    'GET /deliveries/:id/review': ({ params }) => getDeliveryReview(db, github, params.id),
    'GET /deliveries/:id': ({ params }) => getDelivery(db, params.id),
    'GET /deliveries/:id/history': async ({ params }) => deliveryHistory(db, (await getDelivery(db, params.id)).id),
    'PUT /deliveries/:id/dependencies': async ({ params, body }) => {
      const updated = await orchestrator.commands.setDeliveryDependencies(params.id, body.dependsOn, actor)
      return updated.find(e => e.id === params.id)!
    },
    'PATCH /deliveries/:id': ({ params, body }) => orchestrator.commands.patchDelivery(params.id, body, actor),

    'GET /projects/:slug/tasks': async ({ params, query }) => listTasks(db, await findProjectBySlug(db, params.slug), query.view),
    'GET /projects/:slug/pull-requests': async ({ params }) => listPullRequests(db, orchestrator.merges, await findProjectBySlug(db, params.slug)),
    'GET /projects/:slug/pull-requests/:number': async ({ params }) => readPullRequest(github, await findProjectBySlug(db, params.slug), taskNumber(params.number)),
    'GET /projects/:slug/pull-requests/:number/guide': async ({ params }) => guides.get(await findProjectBySlug(db, params.slug), taskNumber(params.number)),
    'POST /projects/:slug/pull-requests/:number/guide': async ({ params }) => guides.generate(await findProjectBySlug(db, params.slug), taskNumber(params.number)),

    'POST /projects/:slug/tasks/:number/subtasks': async ({ params, body }) => {
      const project = await findProjectBySlug(db, params.slug)
      return orchestrator.commands.addSubtask(project, await findTaskId(db, project.id, taskNumber(params.number)), body, actor)
    },
    'POST /projects/:slug/tasks': async ({ params, body }) => orchestrator.commands.createTask(await findProjectBySlug(db, params.slug), body, actor),
    'GET /projects/:slug/tasks/:number/pull-request': async ({ params }) => {
      const project = await findProjectBySlug(db, params.slug)
      const task = await loadTask(db, await findTaskId(db, project.id, taskNumber(params.number)))
      if (task.pr === null) throw new ApiFailure(404, { code: 'no_pull_request' })
      return readPullRequest(github, project, task.pr.number)
    },
    'GET /projects/:slug/tasks/:number': async ({ params }) => loadTask(db, await taskIdOf(params)),
    'POST /projects/:slug/tasks/:number/transitions': async ({ params, body }) => orchestrator.commands.transitionTask(await taskIdOf(params), body, actor),
    'PATCH /projects/:slug/tasks/:number': async ({ params, body }) => {
      const project = await findProjectBySlug(db, params.slug)
      return orchestrator.commands.patchTask(project, await findTaskId(db, project.id, taskNumber(params.number)), body, actor)
    },
    'DELETE /projects/:slug/tasks/:number': async ({ params, body }) => {
      await orchestrator.human.deleteTask(await taskIdOf(params), actor, body.reason ?? null)
    },
    'POST /projects/:slug/tasks/:number/approve': async ({ params }) => orchestrator.commands.approveTask(await taskIdOf(params), actor),
    'POST /projects/:slug/tasks/:number/resume': async ({ params }) => orchestrator.human.resumeTask(await taskIdOf(params), actor),
    'GET /projects/:slug/tasks/:number/designs': async ({ params }) => listDesignVersions(db, blobs, await taskIdOf(params)),
    'POST /projects/:slug/tasks/:number/designs/:version/approve': async ({ params, body }) => {
      const taskId = await taskIdOf(params)
      await orchestrator.human.approveDesign(taskId, taskNumber(params.version), body.note || undefined, actor)
      return loadTask(db, taskId)
    },
    'GET /projects/:slug/tasks/:number/comments': async ({ params }) => listComments(db, await taskIdOf(params)),
    'POST /projects/:slug/tasks/:number/comments': async ({ params, body }) => orchestrator.commands.addComment(await taskIdOf(params), body, actor),
    'GET /projects/:slug/tasks/:number/history': async ({ params }) => listHistory(db, await taskIdOf(params)),
    'GET /projects/:slug/tasks/:number/evidence': async ({ params }) => taskEvidence(db, await taskIdOf(params)),
    'GET /projects/:slug/tasks/:number/reviews': async ({ params }) => listReviews(db, await taskIdOf(params)),
    'GET /evidence/:id/file': async ({ params }, c) => {
      const found = await readEvidenceFile(db, blobs, params.id)
      if (!found) throw notFound()
      c.header('accept-ranges', 'bytes')
      return serveBlob(c, found.file, evidenceHeaders(found.contentType, found.fileName))
    },

    'GET /agents': () => listAgents(db),
    'POST /agents': ({ body }) => orchestrator.commands.createAgent(body, actor),
    'PATCH /agents/:id': ({ params, body }) => orchestrator.commands.patchAgent(params.id, body, actor),
    'PUT /agents/:id/avatar': {
      use: [avatarBodyLimit],
      handle: async ({ params }, c) => {
        const data = new Uint8Array(await c.req.arrayBuffer())
        return orchestrator.commands.setAgentAvatar(params.id, { data, type: checkAvatar(data, c.req.header('content-type')) })
      }
    },
    'DELETE /agents/:id/avatar': ({ params }) => orchestrator.commands.setAgentAvatar(params.id, null),
    'GET /agents/:id/avatar': async ({ params }, c) => serveAvatar(c, await readAvatar(db, blobs, { agentId: params.id })),
    'POST /projects/:slug/attachments': {
      use: [attachmentBodyLimit],
      handle: async ({ params, query }, c) => {
        const data = new Uint8Array(await c.req.arrayBuffer())
        return createAttachment(db, blobs, params.slug, { data, contentType: c.req.header('content-type'), name: query.name }, actor)
      }
    },
    // An attachment never changes, so it can be cached for good. nosniff
    // keeps browsers to the stored (always raster image) type.
    'GET /attachments/:id/file': async ({ params }, c) => {
      const attachment = await readAttachment(db, blobs, params.id)
      if (!attachment) throw new ApiFailure(404, { code: 'not_found' })
      // Ranges, so an agent's video (D39) seeks and plays in Safari
      c.header('accept-ranges', 'bytes')
      return serveBlob(c, attachment.file, {
        'content-type': attachment.type,
        'cache-control': IMMUTABLE_CACHE,
        'x-content-type-options': 'nosniff'
      })
    },
    'GET /designs/:versionId/screenshots/:index': async ({ params }, c) => {
      const file = await readDesignScreenshot(db, blobs, params.versionId, Number(params.index))
      if (!file) throw new ApiFailure(404, { code: 'not_found' })
      return c.body(bytes(file.data), 200, { ...DESIGN_BUNDLE_HEADERS, 'content-type': file.type })
    },
    // Without the trailing slash, a prototype's relative asset paths would
    // resolve outside its bundle
    'GET /designs/:versionId/files': (_, c) => c.redirect(`${c.req.path}/`, 301),
    'GET /me': () => getProfile(db, ownerId()),
    'PATCH /me': ({ body }) => orchestrator.commands.patchProfile(ownerId(), body),
    // Only the human hands out or takes back an outside agent's access (D37)
    'GET /mcp': () => {
      ownerId()
      return mcp.settings()
    },
    'GET /mcp/tokens': () => {
      ownerId()
      return mcp.list()
    },
    'POST /mcp/tokens': ({ body }) => {
      ownerId()
      return mcp.create(body)
    },
    'DELETE /mcp/tokens/:id': ({ params }) => {
      ownerId()
      return mcp.revoke(params.id)
    },
    'PUT /me/avatar': {
      use: [avatarBodyLimit],
      handle: async (_, c) => {
        const data = new Uint8Array(await c.req.arrayBuffer())
        return orchestrator.commands.setUserAvatar(ownerId(), { data, type: checkAvatar(data, c.req.header('content-type')) })
      }
    },
    'DELETE /me/avatar': () => orchestrator.commands.setUserAvatar(ownerId(), null),
    'GET /me/avatar': async (_, c) => serveAvatar(c, await readAvatar(db, blobs, { userId: ownerId() })),

    'GET /inbox': () => loadInbox(db, runner, orchestrator.reins),
    'POST /inbox/read': async ({ body }) => {
      await markInboxRead(db, body)
      events.publish({ type: 'inbox.read', itemType: body.type, id: body.id })
      return { ok: true }
    },
    'POST /inbox/:taskId/actions': async ({ params, body }) => ({ task: await orchestrator.human.inboxAction(params.taskId, body, actor) }),

    'GET /status': () => ({ ...orchestrator.controls.status, runners: runner.status().runners }),
    'POST /stop-all': async () => {
      await orchestrator.controls.stopAll(actor)
      return orchestrator.controls.status
    },
    'POST /resume-all': async () => {
      await orchestrator.controls.resumeAll(actor)
      return orchestrator.controls.status
    },
    'POST /update-hold': async () => ({ busy: await orchestrator.controls.holdForUpdate() }),
    'DELETE /update-hold': () => {
      orchestrator.controls.releaseUpdate()
      return orchestrator.controls.status
    },
    'POST /deployments': async ({ body }, c) => {
      const { deployment, created } = await recordDeployment(db, body)
      // The response doesn't wait for the notes
      if (created) {
        events.publish({ type: 'deployment.updated', deployment })
        setImmediate(() => void releaseNotes.sweep())
      }
      return c.json(deployment, created ? 201 : 200)
    },
    'POST /pm-messages/:id/read': ({ params }) => updatePmMessage(db, events, params.id),
    'POST /pm-messages/:id/dismiss': ({ params }) => updatePmMessage(db, events, params.id, true),
    'POST /deployments/:id/read': ({ params }) => updateDeploymentInbox(db, events, params.id),
    'POST /deployments/:id/dismiss': ({ params }) => updateDeploymentInbox(db, events, params.id, true),

    'GET /runs': ({ query: { runnerId, agentId, taskId, since, active } }) => listRuns(db, { ...(runnerId && { runnerId }), ...(agentId && { agentId }), ...(taskId && { taskId }), ...(since && { since }), active }),
    'GET /runs/:id': ({ params }) => getRun(db, params.id),
    // A Reins turn's too, while the web still asks here for them (D36)
    'GET /runs/:id/transcript': async ({ params }) => await readRunTranscript(db, transcripts, params.id).catch(async (error: unknown) => {
      const turn = error instanceof ApiFailure && error.status === 404 ? await reins?.turnEvents(params.id) : null
      if (!turn) throw error
      return turn
    }),
    'POST /runs/:id/stop': async ({ params }) => {
      await orchestrator.human.stopRun(params.id, actor)
      return getRun(db, params.id)
    },
    'POST /projects/:slug/runs/:runId/messages': async ({ params, body }) => orchestrator.human.messageRun((await findProjectBySlug(db, params.slug)).id, params.runId, body, actor),

    'GET /events': (_, c) => streamSSE(c, async (stream) => {
      const closed = new Promise<void>(resolve => stream.onAbort(resolve))
      const send = (event: ServerEvent) => stream.writeSSE({ event: event.type, data: JSON.stringify(event) }).catch(() => {})
      const unsubscribe = events.subscribe((event) => {
        void send(event)
      })
      // Cloudflare drops proxied connections idle for ~100 s (D12)
      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {})
      }, SSE_HEARTBEAT_MS)
      heartbeat.unref()
      try {
        await stream.writeSSE({ event: 'ready', data: '' })
        await closed
      } finally {
        clearInterval(heartbeat)
        unsubscribe()
      }
    })
  })
  return app
}
