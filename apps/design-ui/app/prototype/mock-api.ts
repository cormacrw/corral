import type { DesignProject, DesignSession, DesignSessionSummary, DesignVersion, PlanMessage } from '@corral/contracts'
import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import { cloneMock } from '#layers/ui/app/lib/mock'
import type { DesignEndpoint, DesignRequest, DesignResponse } from '#layers/design/app/queries/endpoints'
import { DesignError } from '#layers/design/app/queries/client'
import * as reins from '#layers/reins/app/prototype/fixtures'
import { coverage, sendBlocked } from '#layers/design/app/features/design-module/utils/send'
import { components, projects, sessions } from './fixtures'

// The Design API for the static prototype (`pnpm prototype`, D20), answered
// from ./fixtures in memory. Rebuild queues a build that finishes after a few
// seconds, so the polling and the Rebuild rules can be seen working.

const BUILD_MS = 6_000

function project(key: string): DesignProject {
  const found = projects.find(p => p.key === key)
  if (!found) throw new DesignError(404, 'not_found', 'Not found')
  // A build started here finishes once its time is up
  if (found.build && found.build.status !== 'failed' && Date.now() - new Date(found.build.startedAt).getTime() > BUILD_MS && found.build.id.startsWith('mock-')) {
    found.catalog = { ...found.build, status: 'succeeded', finishedAt: new Date().toISOString() }
    found.build = null
  }
  return found
}

function session(id: string): DesignSession {
  const found = sessions.find(s => s.id === id)
  if (!found) throw new DesignError(404, 'not_found', 'Not found')
  return found
}
function summary({ messages: _m, turns: _t, stories: _s, preview: _p, versions: _v, live: _l, ...rest }: DesignSession): DesignSessionSummary {
  return rest
}
function reply(s: DesignSession, text: string): DesignSession {
  const now = new Date().toISOString()
  const turnId = `t-${Date.now()}`
  const number = s.turns.length + 1
  s.turns.push({ id: turnId, number, status: 'built', commit: '0c0ffee', steps: 1, startedAt: now, endedAt: now, build: { status: 'succeeded', seconds: 12, error: null, log: null }, touched: [] })
  s.messages.push({ id: `${turnId}-h`, sessionId: s.id, role: 'human', kind: 'message', text, turnId, createdAt: now })
  s.messages.push({ id: `${turnId}-d`, sessionId: s.id, role: 'designer', kind: 'message', text: 'Done. The preview has the change.', turnId, createdAt: now })
  s.preview = { turnId, turn: number, commit: '0c0ffee', builtAt: now }
  s.updatedAt = now
  // A reply after sending leaves the version as sent: the session is open again
  if (s.latestVersion) s.changedSinceVersion = true
  return s
}

// Freezes the preview as the next version and opens its Plan session in
// Reins' fixtures, with the human's message linking back to the session
function sendVersion(s: DesignSession, note: string): DesignVersion {
  const reason = sendBlocked(s)
  if (reason) throw new DesignError(409, reason, 'The session can\'t be sent now')
  const now = new Date().toISOString()
  const number = (s.latestVersion?.number ?? 0) + 1
  const covers = coverage(s).map(c => ({ componentId: c.componentId, title: c.title, stories: c.stories.map(({ id, title }) => ({ id, title })) }))
  const planSessionId = `s-design-${s.id}-v${number}`
  const text = [`Build [**design v${number} of “${s.title}”**](/design/sessions/${s.id}) (${covers.map(c => c.title).join(', ')})`, note.trim()].filter(Boolean).join('\n\n')
  reins.planSessions.unshift({
    id: planSessionId, projectId: 'p-corral', title: `Build: ${s.title} v${number}`, runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: text, unread: false, closed: false, status: 'none', activeRunId: null, createdAt: now, updatedAt: now
  })
  reins.planMessages[planSessionId] = [{ id: `${planSessionId}-1`, sessionId: planSessionId, role: 'human', kind: 'message', text, recommendation: null, options: null, planId: null, runId: null, createdAt: now } as PlanMessage]
  const version: DesignVersion = {
    id: `v-${s.id}-${number}`, sessionId: s.id, number, note: note.trim(), branch: s.branch, commit: s.preview!.commit, sentAt: now,
    covers, screenshots: s.stories.length, planSessionId, tasks: []
  }
  s.versions.push(version)
  s.latestVersion = { id: version.id, number, sentAt: now, planSessionId }
  s.changedSinceVersion = false
  return version
}

type Routes = { [K in DesignEndpoint]: (request: DesignRequest<K>) => DesignResponse<K> }
const routes: Routes = {
  'GET /projects': () => projects.map(p => project(p.key)),
  'GET /projects/:project/catalog': ({ params }) => ({
    project: project(params.project),
    components: components.filter(c => c.project === params.project).map(({ component: c, origin }) => ({
      id: c.id, title: c.title, group: c.group, source: c.source, stories: c.stories.length, origin, openSessions: 0
    }))
  }),
  'POST /projects/:project/builds': ({ params }) => {
    const p = project(params.project)
    if (p.setup !== 'declared') throw new DesignError(409, 'not_set_up', 'The project declares no catalog build')
    const head = p.catalog ?? p.build
    p.build = {
      id: `mock-${Date.now()}`, status: 'building', commit: head?.commit ?? '0000000', commitTitle: head?.commitTitle ?? '', taskRef: null,
      runner: 'home-server', startedAt: new Date().toISOString(), finishedAt: null, error: null, log: null
    }
    return p
  },
  'GET /projects/:project/components/:component': ({ params }) => {
    const found = components.find(c => c.project === params.project && c.component.id === params.component)
    if (!found) throw new DesignError(404, 'not_found', 'Not found')
    return { ...found.component, project: params.project, origin: found.origin, sessions: sessions.filter(s => s.project === params.project && s.components.includes(params.component)).map(summary) }
  },
  // Sessions answer at once: a reply is a built turn that touched nothing new
  'GET /sessions': () => sessions.map(summary),
  'POST /sessions': ({ body }) => {
    const id = `ds-${Date.now()}`
    const now = new Date().toISOString()
    const created: DesignSession = {
      id, project: body.project, title: body.message.slice(0, 60), branch: `design/session-${id}`, designer: 'Iris', status: 'idle',
      components: body.componentId ? [body.componentId] : [], createdAt: now, updatedAt: now, latestVersion: null, changedSinceVersion: false,
      messages: [], turns: [], stories: [], preview: null, versions: [], live: []
    }
    sessions.unshift(created)
    return reply(created, body.message)
  },
  'GET /sessions/:id': ({ params }) => session(params.id),
  'POST /sessions/:id/messages': ({ params, body }) => reply(session(params.id), body.text),
  'POST /sessions/:id/stop': ({ params }) => session(params.id),
  // No event stream in the prototype: it polls
  'GET /events': () => new Blob(),
  'POST /sessions/:id/versions': ({ params, body }) => sendVersion(session(params.id), body.note ?? '')
}

export function mockDesign<K extends DesignEndpoint>(key: K, request: DesignRequest<K>): DesignResponse<K> {
  return cloneMock((routes[key] as (request: DesignRequest<K>) => DesignResponse<K>)(cloneMock(request)))
}
