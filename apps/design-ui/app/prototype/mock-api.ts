import { cloneMock } from '#layers/ui/app/lib/mock'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import * as reins from '#layers/reins/app/prototype/fixtures'
import type { DesignEndpoint, DesignRequest, DesignResponse } from '#layers/design/app/queries/endpoints'
import type { DesignComponentSummary, DesignProject, DesignSession, DesignSessionSummary, DesignVersion } from '#layers/design/app/queries/types'
import { DesignError } from '#layers/design/app/queries/client'
import { manifests, origins, projects, sessions } from './fixtures'

// The Design API for the static prototype (`pnpm prototype`, D20), answered
// from ./fixtures in memory. Writes play out on timers the way the service
// would: a turn runs, then its preview rebuilds; a catalog build finishes.

const notFound = (): never => {
  throw new DesignError(404, 'not_found', 'Not found')
}
const now = () => new Date().toISOString()
const open = (s: DesignSession) => !s.latestVersion || s.changedSinceVersion
const summary = ({ messages: _m, turns: _t, stories: _s, preview: _p, versions: _v, live: _l, ...s }: DesignSession): DesignSessionSummary => s
const project = (key: string): DesignProject => {
  const p = projects.find(x => x.key === key) ?? notFound()
  return { ...p, components: manifests[key]?.components.length ?? 0, openSessions: sessions.filter(s => s.project === key && open(s)).length }
}
const session = (id: string) => sessions.find(s => s.id === id) ?? notFound()
const componentSummary = (key: string, id: string): DesignComponentSummary => {
  const c = manifests[key]!.components.find(x => x.id === id)!
  return { id: c.id, title: c.title, group: c.group, source: c.source, stories: c.stories.length, origin: origins[c.id]!, openSessions: sessions.filter(s => s.project === key && s.components.includes(c.id) && open(s)).length }
}

function runTurn(s: DesignSession, text: string) {
  const number = s.turns.length + 1
  const id = `${s.id}-t${number}`
  s.messages.push({ id: `${s.id}-m${s.messages.length + 1}`, sessionId: s.id, role: 'human', kind: 'message', text, turnId: null, createdAt: now() })
  s.turns.push({ id, number, status: 'running', commit: null, steps: 0, startedAt: now(), endedAt: null, build: null, touched: [] })
  s.status = 'running'
  s.live = [{ type: 'message', text: 'Looking at the component and its stories.' }]
  s.updatedAt = now()
  if (s.latestVersion) s.changedSinceVersion = true
  const turn = s.turns.at(-1)!
  setTimeout(() => {
    s.messages.push({ id: `${s.id}-m${s.messages.length + 1}`, sessionId: s.id, role: 'designer', kind: 'message', text: 'Done. I changed the story you were looking at; the preview updates when the catalog has rebuilt.', turnId: id, createdAt: now() })
    Object.assign(turn, { status: 'rebuilding', commit: Math.random().toString(16).slice(2, 10), endedAt: now(), build: { status: 'building', seconds: null, error: null, log: null }, touched: s.stories.slice(0, 1).map(({ componentId, storyId }) => ({ componentId, storyId, change: 'changed' })) })
    s.status = 'rebuilding'
    s.live = []
    setTimeout(() => {
      Object.assign(turn, { status: 'built', build: { status: 'succeeded', seconds: 4, error: null, log: null } })
      s.status = 'idle'
      s.preview = { turnId: id, turn: number, commit: turn.commit!, builtAt: now() }
      s.updatedAt = now()
    }, 4000)
  }, 4000)
}

type Routes = { [K in DesignEndpoint]: (request: DesignRequest<K>) => DesignResponse<K> }
const routes: Routes = {
  'GET /projects': () => projects.map(p => project(p.key)),
  'GET /projects/:project/catalog': ({ params }) => ({ project: project(params.project), components: (manifests[params.project]?.components ?? []).map(c => componentSummary(params.project, c.id)) }),
  'POST /projects/:project/builds': ({ params }) => {
    const p = projects.find(x => x.key === params.project) ?? notFound()
    const last = p.build ?? p.catalog
    p.build = { id: `b-${Date.now()}`, status: 'building', commit: last?.commit ?? '00000000', commitTitle: last?.commitTitle ?? '', taskRef: last?.taskRef ?? null, runner: 'home-server', startedAt: now(), finishedAt: null, error: null, log: null }
    const started = p.build
    setTimeout(() => {
      if (p.build !== started) return
      p.catalog = { ...started, status: 'succeeded', finishedAt: now() }
      p.build = null
      manifests[p.key] ??= { version: 1, components: [] }
    }, 5000)
    return project(p.key)
  },
  'GET /projects/:project/components/:component': ({ params }) => {
    const c = manifests[params.project]?.components.find(x => x.id === params.component) ?? notFound()
    return { ...c, project: params.project, origin: origins[c.id]!, sessions: sessions.filter(s => s.project === params.project && s.components.includes(c.id)).map(summary) }
  },
  'GET /sessions': () => sessions.map(summary),
  'POST /sessions': ({ body }) => {
    const id = `ds-${Date.now().toString(36)}`
    const c = manifests[body.project]?.components.find(x => x.id === body.componentId)
    const created: DesignSession = {
      id, project: body.project, title: body.message.split('\n')[0]!.slice(0, 60) || 'New session', branch: `design/session-${id}`, designer: 'Iris', status: 'idle',
      components: c ? [c.id] : [], createdAt: now(), updatedAt: now(), latestVersion: null, changedSinceVersion: false, messages: [], turns: [],
      stories: c ? [{ componentId: c.id, storyId: c.stories[0]!.id, componentTitle: c.title, change: 'changed', story: c.stories[0]! }] : [], preview: null, versions: [], live: []
    }
    sessions.unshift(created)
    runTurn(created, body.message)
    return created
  },
  'GET /sessions/:id': ({ params }) => session(params.id),
  'POST /sessions/:id/messages': ({ params, body }) => {
    const s = session(params.id)
    runTurn(s, body.text)
    return s
  },
  'POST /sessions/:id/versions': ({ params, body }) => {
    const s = session(params.id)
    const number = s.versions.length + 1
    const planSessionId = `s-design-${s.id}-${number}`
    const covers = new Map<string, DesignVersion['covers'][number]>()
    for (const t of s.stories) {
      if (!covers.has(t.componentId)) covers.set(t.componentId, { componentId: t.componentId, title: t.componentTitle, stories: [] })
      covers.get(t.componentId)!.stories.push({ id: t.storyId, title: t.story.title })
    }
    const version: DesignVersion = { id: `dv-${s.id}-${number}`, sessionId: s.id, number, note: body.note, branch: s.branch, commit: s.preview?.commit ?? '', sentAt: now(), covers: [...covers.values()], screenshots: s.stories.length, planSessionId, tasks: [] }
    s.versions.push(version)
    s.latestVersion = { id: version.id, number, sentAt: version.sentAt, planSessionId }
    s.changedSinceVersion = false
    // The Plan session it opens in Chat, with the human's message linking the version
    const text = `Build [design v${number} of “${s.title}”](#/design/sessions/${s.id}) (${version.covers.map(c => c.title).join(', ')}).${body.note ? `\n\n${body.note}` : ''}`
    reins.planSessions.unshift({ id: planSessionId, projectId: 'p-corral', title: `Build: ${s.title}`, runtime: DEFAULT_AGENT_RUNTIME, model: null, preview: text, unread: false, closed: false, status: 'none', activeRunId: null, createdAt: now(), updatedAt: now() })
    reins.planMessages[planSessionId] = [{ id: `${planSessionId}-m1`, sessionId: planSessionId, role: 'human', kind: 'message', text, recommendation: null, options: null, planId: null, runId: null, createdAt: now() }]
    return version
  }
}

export function mockDesign<K extends DesignEndpoint>(key: K, request: DesignRequest<K>): DesignResponse<K> {
  return cloneMock((routes[key] as (request: DesignRequest<K>) => DesignResponse<K>)(cloneMock(request)))
}
