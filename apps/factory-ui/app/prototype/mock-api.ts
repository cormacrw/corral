import { flowMetricsQuery } from '@corral/contracts'
import { checkDeliveryDependencies, deliveryCounts, isActiveRun } from '@corral/core'
import type { Agent, Attachment, CreateTaskInput, Deployment, DraftSession, EndpointBody, EndpointParams, EndpointQuery, EndpointResponse, Profile, Project, PullRequestDetail, PullRequestGuide, ReleaseNotesItem, RunEvent, ServerEvent, Task, WebEndpoint } from '@corral/contracts'
import { cloneMock } from '#layers/ui/app/lib/mock'
import { ApiError } from '#layers/factory/app/queries/client'
import type { FactoryEndpoint } from '#layers/factory/app/queries/endpoints'
import * as f from './fixtures'

// The server API for the static prototype (`pnpm prototype`, D20): every
// endpoint Factory's client calls (`web` in the contracts endpoint table, less
// Reins', whose own mock is apps/reins-ui/app/prototype),
// answered from ./fixtures in memory. Reads return the fixtures; writes change
// them for the session so clicks show their result, and reload resets
// everything. Writes send the live events the server publishes for them
// through onMockEvent.

interface MockRequest<K extends WebEndpoint> {
  params: EndpointParams<K>
  body: EndpointBody<K>
  query: EndpointQuery<K>
}
type MockRoutes = { [K in FactoryEndpoint]: (request: MockRequest<K>) => EndpointResponse<K> | Promise<EndpointResponse<K>> }

function notFound(): never {
  throw new ApiError(404, { code: 'not_found' }, 'Not found')
}

function project(slug: string) {
  return f.projects.find(p => p.slug === slug) ?? notFound()
}

function taskIn(slug: string, number: string): Task {
  const p = project(slug)
  return f.tasks.find(t => t.projectId === p.id && t.number === Number(number)) ?? notFound()
}

function dataUrl(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function flowWindow(window: string | undefined) {
  const parsed = flowMetricsQuery.safeParse({ window })
  if (!parsed.success) throw new ApiError(400, null, 'Invalid flow window')
  return parsed.data.window
}

function patchAgent(id: string, fields: Partial<Agent>): Agent {
  const agent = Object.assign(f.agents.find(a => a.id === id) ?? notFound(), fields)
  emit({ type: 'agent.updated', agent })
  return agent
}

function patchProfile(fields: Partial<Profile>): Profile {
  const profile = Object.assign(f.profile, fields)
  emit({ type: 'profile.updated', profile })
  return profile
}

function setStatus(fields: Partial<typeof f.status>) {
  Object.assign(f.status, fields)
  emit({ type: 'global.status', status: f.status })
  return f.status
}

function releaseDeployment(item: ReleaseNotesItem): Deployment {
  return { id: item.deploymentId, projectId: item.project.id, fromSha: item.fromSha, toSha: item.toSha, commits: [], notes: item.notes, notesStatus: item.notesStatus, readAt: item.unread ? null : new Date().toISOString(), createdAt: item.at }
}

// Guides asked for this session, by PR number
const guides = new Map<number, PullRequestGuide>()

function pullRequestDetail(number: number): PullRequestDetail {
  const detail = f.pullRequestDetails.find(pr => pr.number === number)
  if (!detail) throw new ApiError(404, { code: 'pull_request_unavailable', number, message: 'Not Found' }, `GitHub couldn't return PR #${number}`)
  return detail
}

// Backlog's New task action opens the created task on mobile.
function addTask(slug: string, input: CreateTaskInput): Task {
  const p = project(slug)
  const number = Math.max(p.nextTaskNumber, ...f.tasks.filter(t => t.projectId === p.id).map(t => t.number + 1))
  const task = f.task(p, number, {
    title: input.title, type: input.type, description: input.description ?? null,
    status: 'backlog', priority: input.priority ?? 'medium', parentId: input.parentId ?? null,
    humanReview: input.humanReview ?? p.humanReviewDefault,
    acceptanceCriteria: (input.acceptanceCriteria ?? []).map((text, position) => ({ id: `mock-${number}-${position}`, ...(typeof text === 'string' ? { text } : text), position, met: null })),
    dependsOn: (input.dependsOn ?? []).map(n => `${p.prefix}-${n}`)
  })
  p.nextTaskNumber = number + 1
  f.tasks.push(task)
  emit({ type: 'task.created', task })
  return task
}

// Drafts by the conversation they belong to, newest first, as the server
// lists them. The conversations are Reins', so a draft names its own.
export function drafts(projectId: string): DraftSession[] {
  const rows = f.tasks.filter(t => t.projectId === projectId && t.status === 'draft').toSorted((a, b) => a.number - b.number)
  const sessions = new Map(rows.flatMap(t => t.draftSession ? [[t.draftSession.id, t.draftSession.title] as const] : []))
  return [...sessions]
    .map(([id, title]) => {
      const planned = f.plans[id] ?? []
      const updatedAt = [...planned.map(p => p.createdAt), ...rows.filter(t => t.draftSession?.id === id).map(t => t.updatedAt)].toSorted().at(-1)!
      return {
        sessionId: id, title, updatedAt,
        planStatus: planned.at(-1)?.status ?? null,
        drafts: rows.filter(t => t.draftSession?.id === id).map(t => ({ taskId: t.id, ref: t.ref, title: t.title, type: t.type, priority: t.priority }))
      }
    })
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

// The live stream: useLive listens here instead of /api/events
const eventListeners = new Set<(event: ServerEvent) => void>()
export function onMockEvent(listener: (event: ServerEvent) => void): () => void {
  eventListeners.add(listener)
  return () => eventListeners.delete(listener)
}
// Reins' mock sends its events here too: they share Factory's stream for now
export function emit(event: ServerEvent): void {
  for (const listener of eventListeners) listener(JSON.parse(JSON.stringify(event)) as ServerEvent)
}

let nextId = 0

const routes: MockRoutes = {
  'POST /runners/:runnerId/update': ({ params }) => {
    const runner = f.runner.runners.find(r => r.id === params.runnerId) ?? notFound()
    Object.assign(runner, { draining: true, updateRequested: true, updateState: '' })
    emit({ type: 'runner.status', status: f.runner })
    return runner
  },
  'GET /runner': () => f.runner,
  'GET /status': () => ({ ...f.status, runners: f.runner.runners }),
  'DELETE /update-hold': () => setStatus({ updating: false }),
  'POST /stop-all': () => setStatus({ stopped: true }),
  'POST /resume-all': () => setStatus({ stopped: false }),

  'GET /perf/summary': ({ query }) => f.perfSummaries[query.window ?? '24h'],

  'GET /setup/repos': () => f.repos,
  'POST /setup/check-repo': ({ body }) => ({
    repository: body.repository,
    defaultBranch: 'main',
    checks: [
      { id: 'can_push', ok: true, title: 'Can push', detail: 'Your GitHub login can push here' },
      { id: 'not_used', ok: true, title: 'Not used', detail: 'No other project uses it' },
      { id: 'cloned', ok: true, title: 'Cloned', detail: 'The runner has a clone' }
    ],
    ready: true
  }),
  'GET /setup/clis': () => f.clis,

  'GET /projects': () => f.projects,
  'POST /projects': ({ body }) => {
    const now = new Date().toISOString()
    const created: Project = {
      ...f.projects[0]!, id: `mock-project-${++nextId}`, name: body.name, slug: body.slug ?? body.name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/^-|-$/g, ''),
      prefix: body.prefix, repository: body.repository, defaultBranch: body.defaultBranch, thumbnailColor: null, thumbnailUrl: null, nextTaskNumber: 1, paused: false,
      ...(body.mergeMethod && { mergeMethod: body.mergeMethod }),
      ...(body.humanReviewDefault !== undefined && { humanReviewDefault: body.humanReviewDefault }),
      ...(body.defaultReviewMode && { defaultReviewMode: body.defaultReviewMode }),
      createdAt: now, updatedAt: now
    }
    f.projects.push(created)
    emit({ type: 'project.created', project: created })
    return created
  },
  'GET /projects/:slug/metrics/flow': ({ params, query }) => {
    project(params.slug)
    return f.flowMetrics(params.slug, flowWindow(query.window))
  },
  // Cycle time across projects (Home): the busiest project's figures stand in
  'GET /metrics/flow': ({ query }) => {
    const window = flowWindow(query.window)
    const { mergedTaskCount, cycleTime } = f.flowMetrics(f.projects[0]!.slug, window)
    return {
      window,
      current: { mergedTaskCount, cycleTime },
      previous: { mergedTaskCount, cycleTime: { medianMs: cycleTime.medianMs * 1.2, p90Ms: cycleTime.p90Ms * 1.1 } }
    }
  },
  'PATCH /projects/:slug': ({ params, body }) => {
    const p = Object.assign(project(params.slug), body)
    emit({ type: 'project.updated', project: p })
    return p
  },
  'DELETE /projects/:slug': ({ params, body }) => {
    const p = project(params.slug)
    if (body.confirm !== p.name) throw new ApiError(400, { code: 'invalid_input', issues: [{ path: ['confirm'], message: 'Type the project name to remove it' }] }, 'Type the project name to remove it')
    f.projects.splice(f.projects.indexOf(p), 1)
    emit({ type: 'project.deleted', projectId: p.id })
  },
  'PUT /projects/:slug/thumbnail': async ({ params, body }) => {
    const p = project(params.slug)
    Object.assign(p, { thumbnailUrl: await dataUrl(body.get('file') as Blob), updatedAt: new Date().toISOString() })
    emit({ type: 'project.updated', project: p })
    return p
  },
  'DELETE /projects/:slug/thumbnail': ({ params }) => {
    const p = Object.assign(project(params.slug), { thumbnailUrl: null, updatedAt: new Date().toISOString() })
    emit({ type: 'project.updated', project: p })
    return p
  },

  'GET /projects/:slug/tasks': ({ params }) => {
    const p = project(params.slug)
    return f.tasks.filter(t => t.projectId === p.id && t.status !== 'draft')
  },
  'POST /projects/:slug/tasks': ({ params, body }) => addTask(params.slug, body as CreateTaskInput),
  'POST /projects/:slug/tasks/:number/subtasks': ({ params, body }) => {
    const p = project(params.slug)
    const parent = taskIn(params.slug, params.number)
    const delivery = parent.rollup ? f.deliveries.find(e => e.id === parent.rollup!.parentId) : f.addParent(p, parent)
    const created = addTask(p.slug, { ...body as CreateTaskInput, parentId: delivery!.id })
    created.parentTask = { id: parent.id, ref: parent.ref, title: parent.title }
    parent.rollup!.total++
    emit({ type: 'task.updated', task: parent })
    return created
  },
  'GET /projects/:slug/tasks/:number/designs': ({ params }) => {
    const task = taskIn(params.slug, params.number)
    return task.ref === 'COR-4' ? [{ id: 'design-v1', version: 1, status: 'approved', branch: 'design/COR-4', commitSha: 'design-review-v1', spec: '# Review screen', screenshots: [], previewUrl: '', feedback: null, planSessionId: 's-1', createdAt: f.ago(100) }] : (f.designVersions[task.id] ?? [])
  },
  // A real resume goes on to start a run, which the prototype has no use for
  'POST /projects/:slug/tasks/:number/resume': ({ params }) => {
    const task = taskIn(params.slug, params.number)
    Object.assign(task, { paused: false, updatedAt: new Date().toISOString() })
    emit({ type: 'task.updated', task })
    return task
  },
  'POST /projects/:slug/tasks/:number/transitions': ({ params, body }) => {
    const task = taskIn(params.slug, params.number)
    const to = { approve: 'ready', send_back: 'backlog', human_request_changes: 'ready' } as const
    if (body.type === 'human_request_changes') task.reworkReason = 'human_request_changes'
    Object.assign(task, { status: body.type === 'resolve' ? body.to : to[body.type as keyof typeof to], statusReason: null, updatedAt: new Date().toISOString() })
    emit({ type: 'task.updated', task })
    return task
  },
  'POST /projects/:slug/tasks/:number/designs/:version/approve': ({ params }) => {
    const task = taskIn(params.slug, params.number)
    const design = f.designVersions[task.id]?.find(v => v.version === Number(params.version)) ?? notFound()
    design.status = 'approved'
    Object.assign(task, { status: 'approved', updatedAt: new Date().toISOString() })
    emit({ type: 'task.updated', task })
    return task
  },
  'PATCH /projects/:slug/tasks/:number': ({ params, body }) => {
    const task = taskIn(params.slug, params.number)
    const previousParentId = task.parentId
    Object.assign(task, body, { updatedAt: new Date().toISOString() })
    emit({ type: 'task.updated', task })
    // Keep the prototype's live delivery totals in step with task edits, as the
    // server does after a merge.
    for (const id of new Set([previousParentId, task.parentId])) {
      const delivery = f.deliveries.find(e => e.id === id)
      if (!delivery) continue
      Object.assign(delivery, {
        ...deliveryCounts(f.tasks.filter(t => t.parentId === id)),
        updatedAt: task.updatedAt
      })
      emit({ type: 'delivery.updated', delivery })
    }
    return task
  },
  'DELETE /projects/:slug/tasks/:number': ({ params }) => {
    const task = taskIn(params.slug, params.number)
    f.tasks.splice(f.tasks.indexOf(task), 1)
    emit({ type: 'task.deleted', taskId: task.id, projectId: task.projectId })
  },
  'GET /tasks/:ref': ({ params }) => f.tasks.find(t => t.ref === params.ref) ?? notFound(),
  'GET /projects/:slug/tasks/:number/comments': ({ params }) => f.comments[taskIn(params.slug, params.number).id] ?? [],
  'POST /projects/:slug/tasks/:number/comments': ({ params, body }) => {
    const t = taskIn(params.slug, params.number)
    const comment = { id: `cm-${Date.now()}`, taskId: t.id, author: { kind: 'human' as const, userId: f.profile.id }, body: body.body, pinned: body.pinned ?? false, createdAt: new Date().toISOString() }
    ;(f.comments[t.id] ??= []).push(comment)
    emit({ type: 'comment.created', comment })
    return comment
  },
  'GET /projects/:slug/tasks/:number/history': ({ params }) => f.history[taskIn(params.slug, params.number).id] ?? [],
  'GET /projects/:slug/tasks/:number/evidence': ({ params }) => f.evidence[taskIn(params.slug, params.number).id] ?? [],
  'GET /projects/:slug/tasks/:number/reviews': ({ params }) => f.reviews[taskIn(params.slug, params.number).id] ?? [],

  'POST /projects/:slug/attachments': async ({ params, body, query }) => {
    project(params.slug)
    const id = `mock-attachment-${++nextId}`
    return { id, mimeType: body.type as Attachment['mimeType'], fileName: query.name ?? 'image', byteSize: body.size, url: await dataUrl(body) }
  },

  'GET /projects/:slug/pull-requests': ({ params }) => {
    const p = project(params.slug)
    return f.pullRequests.filter(pr => pr.taskRef.startsWith(`${p.prefix}-`))
  },
  'GET /projects/:slug/pull-requests/:number': ({ params }) => {
    project(params.slug)
    return pullRequestDetail(Number(params.number))
  },
  'GET /projects/:slug/pull-requests/:number/guide': ({ params }) => {
    project(params.slug)
    return guides.get(Number(params.number)) ?? { status: 'none', headSha: null, steps: [], error: null, generatedAt: null }
  },
  // Ready at once: one step per file, in the PR's order
  'POST /projects/:slug/pull-requests/:number/guide': ({ params }) => {
    project(params.slug)
    const detail = pullRequestDetail(Number(params.number))
    const guide: PullRequestGuide = {
      status: 'ready', headSha: detail.headSha, error: null, generatedAt: new Date().toISOString(),
      steps: detail.files.map((file, index) => ({ id: `step-${index + 1}`, title: file.path, why: `The ${file.status} file in this change.`, criterionIds: [], hunks: file.patch ? [{ path: file.path, hunk: 0 }] : [] }))
    }
    guides.set(detail.number, guide)
    return guide
  },

  'GET /projects/:slug/deliveries': ({ params }) => f.deliveries.filter(e => e.projectId === project(params.slug).id),
  'GET /deliveries/:id/review': ({ params }) => {
    const review = f.deliveryReview(params.id) ?? notFound()
    if (review.reviewMode === 'direct') {
      const message = 'This task merges its subtasks straight to the target branch, so it has no task review'
      throw new ApiError(409, { code: 'invalid_input', issues: [{ message }] }, message)
    }
    return review
  },
  'POST /deliveries/:id/review': ({ params, body }) => {
    const delivery = f.deliveries.find(e => e.id === params.id) ?? notFound()
    const { action, headSha } = body
    if (action === 'decide') return { ok: true }
    // As on the server: a moved head loses review, so the item leaves the Inbox
    if (headSha === 'stale-head') {
      Object.assign(delivery, { reviewState: 'in_review', prHeadSha: 'moved-head' })
      emit({ type: 'delivery.updated', delivery })
      throw new ApiError(409, { code: 'conflict', constraint: 'delivery_review_changed' }, 'delivery_review_changed')
    }
    delivery.reviewState = action === 'approve' ? 'ready_to_merge' : action === 'request_changes' ? 'changes_requested' : 'open'
    emit({ type: 'delivery.updated', delivery })
    return { ok: true }
  },
  // The rebase starts over; the prototype has no rebase to run
  'POST /deliveries/:id/sync/retry': ({ params }) => {
    const delivery = f.deliveries.find(e => e.id === params.id) ?? notFound()
    Object.assign(delivery, { sync: null, updatedAt: new Date().toISOString() })
    emit({ type: 'delivery.updated', delivery })
    return { ok: true }
  },
  'PATCH /deliveries/:id': ({ params, body }) => {
    const delivery = f.deliveries.find(e => e.id === params.id) ?? notFound()
    if (body.reviewMode && body.reviewMode !== delivery.reviewMode && delivery.reviewModeLocked) {
      const message = 'The review mode can\'t change once a subtask has opened a PR'
      throw new ApiError(409, { code: 'invalid_input', issues: [{ message }] }, message)
    }
    Object.assign(delivery, body, { updatedAt: new Date().toISOString() })
    emit({ type: 'delivery.updated', delivery })
    return delivery
  },
  'PUT /deliveries/:id/dependencies': ({ params, body }) => {
    const delivery = f.deliveries.find(e => e.id === params.id) ?? notFound()
    const all = f.deliveries.filter(e => e.projectId === delivery.projectId)
    const dependsOn = [...new Set(body.dependsOn)]
    const graph = new Map(all.map(e => [e.id, e.id === delivery.id ? dependsOn : e.dependsOn]))
    const problems = checkDeliveryDependencies(graph, f.tasks.filter(t => t.projectId === delivery.projectId).map(t => ({
      ...t, dependsOn: t.dependsOn.map(ref => f.tasks.find(x => x.ref === ref)?.id ?? ref)
    })), new Map(all.map(e => [e.id, e.title])))
    if (problems.length) {
      const message = `Dependency cycle or deadlock: ${problems[0]!.deliveries.join(' → ')}`
      throw new ApiError(400, { code: 'invalid_input', issues: [{ message }] }, message)
    }
    delivery.dependsOn = dependsOn
    for (const e of all) {
      e.blocks = all.filter(x => x.dependsOn.includes(e.id)).map(x => x.id)
      emit({ type: 'delivery.updated', delivery: e })
    }
    return delivery
  },
  'GET /deliveries/:id/activity': () => [],
  'GET /deliveries/:id': ({ params }) => {
    const delivery = f.deliveries.find(e => e.id === params.id) ?? notFound()
    return { ...delivery, tasks: f.tasks.filter(t => t.parentId === delivery.id), fixes: f.deliveryFixes[delivery.id] ?? [] }
  },
  'GET /deliveries/:id/history': () => f.deliveryHistory,

  'GET /agents': () => f.agents,
  'POST /agents': ({ body }) => {
    const agent = { ...body, id: `mock-agent-${f.agents.length}`, paused: false, pausedUntil: null, model: null, wakeIntervalSeconds: null, activeRuns: 0, avatarUrl: null } as Agent
    f.agents.push(agent)
    emit({ type: 'agent.updated', agent })
    return agent
  },
  'PATCH /agents/:id': ({ params, body }) => patchAgent(params.id, { ...body, ...(body.paused === false && { pausedUntil: null }) } as Partial<Agent>),
  'PUT /agents/:id/avatar': async ({ params, body }) => patchAgent(params.id, { avatarUrl: await dataUrl(body) }),
  'DELETE /agents/:id/avatar': ({ params }) => patchAgent(params.id, { avatarUrl: null }),
  'GET /me': () => f.profile,
  'PATCH /me': ({ body }) => patchProfile(body),
  'PUT /me/avatar': async ({ body }) => patchProfile({ avatarUrl: await dataUrl(body) }),
  'DELETE /me/avatar': () => patchProfile({ avatarUrl: null }),

  'GET /mcp': () => f.mcpSettings,
  'GET /mcp/tokens': () => f.mcpTokens,
  'POST /mcp/tokens': ({ body }) => {
    const secret = `corral_prototype${Math.random().toString(36).slice(2, 14)}`
    const token = { id: `mcp-token-${f.mcpTokens.length + 1}`, name: body.name, hint: secret.slice(-4), toolsets: body.toolsets, createdAt: new Date().toISOString(), lastUsedAt: null, lastClient: null }
    f.mcpTokens.push(token)
    return { token, secret }
  },
  'DELETE /mcp/tokens/:id': ({ params }) => {
    const index = f.mcpTokens.findIndex(token => token.id === params.id)
    if (index < 0) notFound()
    f.mcpTokens.splice(index, 1)
  },

  'GET /runs': ({ query }) => f.runs.filter(r =>
    (!query?.runnerId || r.runnerId === query.runnerId)
    && (!query.agentId || r.agentId === query.agentId)
    && (!query.taskId || r.taskId === query.taskId)
    && (query.active !== '1' || isActiveRun(r.state))
    && (!query.since || Date.parse(r.queuedAt) >= Date.parse(query.since))),
  'GET /runs/:id': ({ params }) => f.runs.find(run => run.id === params.id) ?? notFound(),
  'GET /runs/:id/transcript': ({ params }) => f.runEvents[params.id] ?? [],
  // Interrupted, holding its task until the human resumes it
  'POST /runs/:id/stop': ({ params }) => {
    const run = f.runs.find(r => r.id === params.id) ?? notFound()
    if (!isActiveRun(run.state)) throw new ApiError(409, { code: 'conflict', constraint: 'run_not_active' }, 'Conflict: run not active')
    Object.assign(run, { state: 'interrupted', endedAt: new Date().toISOString() })
    emit({ type: 'run.updated', run })
    const task = f.tasks.find(t => t.id === run.taskId)
    if (task) {
      Object.assign(task, { paused: true, updatedAt: new Date().toISOString() })
      emit({ type: 'task.updated', task })
    }
    return run
  },
  // A mid-run message: kept as a comment, then the "runner" delivers it and
  // the agent answers, through the same live events as the server's
  'POST /projects/:slug/runs/:runId/messages': ({ params, body }) => {
    const run = f.runs.find(r => r.id === params.runId && r.projectId === project(params.slug).id) ?? notFound()
    const comment = { id: `cm-${Date.now()}`, taskId: run.taskId!, author: { kind: 'human' as const, userId: f.profile.id }, body: body.text.trim(), pinned: false, createdAt: new Date().toISOString() }
    ;(f.comments[run.taskId!] ??= []).push(comment)
    emit({ type: 'comment.created', comment })
    const deliver = (events: RunEvent[]) => {
      const offset = (f.runEvents[run.id] ??= []).length
      f.runEvents[run.id]!.push(...events)
      emit({ type: 'run.events', runId: run.id, offset, events })
    }
    setTimeout(() => deliver([{ type: 'message', text: comment.body }]), 300)
    setTimeout(() => deliver([{ type: 'message', text: 'Got it, I\'ll do that next.' }]), 1200)
    return { runId: run.id, comment }
  },

  'POST /pm-messages/:id/read': ({ params }) => {
    const item = f.pmMessages.find(m => m.id === params.id) ?? notFound()
    item.unread = false
    emit({ type: 'inbox.read', itemType: item.type, id: item.id })
  },
  'POST /pm-messages/:id/dismiss': ({ params }) => {
    const item = f.pmMessages.find(m => m.id === params.id) ?? notFound()
    item.unread = false
    if (!item.resolution) item.at = new Date().toISOString()
    item.resolution = 'You dismissed this message'
    emit({ type: 'pm_message.updated', id: item.id })
  },
  'POST /deployments/:id/read': ({ params }) => {
    const item = f.releaseNotes.find(r => r.deploymentId === params.id) ?? notFound()
    item.unread = false
    const deployment = releaseDeployment(item)
    emit({ type: 'deployment.updated', deployment, markedRead: true })
    return deployment
  },
  'POST /deployments/:id/dismiss': ({ params }) => {
    const item = f.releaseNotes.find(r => r.deploymentId === params.id) ?? notFound()
    item.unread = false
    item.resolution = 'You dismissed these release notes'
    const deployment = releaseDeployment(item)
    emit({ type: 'deployment.updated', deployment })
    return deployment
  },
  'GET /inbox': () => f.inbox(),
  'POST /inbox/read': ({ body }) => {
    f.readItems.add(body.id)
    emit({ type: 'inbox.read', itemType: body.type, id: body.id })
    return { ok: true }
  },
  // Let the static Inbox exercise send and auto-advance without a server.
  'POST /inbox/:taskId/actions': ({ params, body: input }) => {
    const task = f.tasks.find(t => t.id === params.taskId) ?? notFound()
    if (input.action !== 'approve' && input.action !== 'request_changes') {
      if (input.action === 'delete') f.tasks.splice(f.tasks.indexOf(task), 1)
      else task.status = input.action === 'send_back' ? 'backlog' : input.action === 'resolve' ? input.to : 'ready'
      emit(input.action === 'delete' ? { type: 'task.deleted', taskId: task.id, projectId: task.projectId } : { type: 'task.updated', task })
      return { task: input.action === 'delete' ? null : task }
    }
    const item = f.inbox().needsYou.find(i => i.taskId === task.id)
    if (!item || !('taskId' in item) || !item.taskId || task.status !== 'human_review') {
      throw new ApiError(409, { code: 'conflict', constraint: null }, 'This review is no longer actionable')
    }
    const accepted = input.action === 'approve'
    const now = new Date().toISOString()
    const approvedDesign = accepted && task.type === 'design'
    Object.assign(task, { status: approvedDesign ? 'approved' : accepted ? 'merged' : 'ready', mergedAt: accepted && !approvedDesign ? now : null, updatedAt: now })
    if (input.action === 'request_changes') {
      task.reworkReason = 'human_request_changes'
      const comment = { id: `cm-${Date.now()}`, taskId: task.id, author: { kind: 'human' as const, userId: f.profile.id }, body: input.text, pinned: false, createdAt: now }
      ;(f.comments[task.id] ??= []).push(comment)
      emit({ type: 'comment.created', comment })
      task.statusReason = null
    }
    const resolution = approvedDesign ? 'You approved the design' : accepted ? (task.type === 'spike' ? 'You accepted the findings' : 'You approved the merge') : 'You requested changes'
    f.resolvedInbox.unshift({ ...item, message: undefined, since: undefined, newArtifacts: undefined, id: `resolved-${task.id}-${Date.now()}`, type: 'activity', sender: { name: 'You', role: 'system' }, body: resolution, preview: resolution, resolution, at: now })
    emit({ type: 'task.updated', task })
    return { task }
  },

  'GET /projects/:slug/drafts': ({ params }) => drafts(project(params.slug).id)
}

// Answers one call as the server would. Bodies and answers are copied both
// ways, as if over the wire, so pages and fixtures stay apart.
export async function mockCall<K extends FactoryEndpoint>(key: K, request: Partial<MockRequest<K>> = {}): Promise<EndpointResponse<K>> {
  const handle = routes[key] as (request: MockRequest<K>) => EndpointResponse<K> | Promise<EndpointResponse<K>>
  const result = await handle({ params: request.params ?? {}, body: cloneMock(request.body), query: cloneMock(request.query ?? {}) } as MockRequest<K>)
  return cloneMock(result)
}
