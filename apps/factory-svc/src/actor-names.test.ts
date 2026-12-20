import type { AuditEntry, Inbox } from '@corral/contracts'
import type { Actor } from '@corral/core'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { causingRunId } from './actor-names.ts'
import { createTestApp, type TestApp } from './test-app.ts'

const { agents, auditLog, runs, tasks } = schema

// Audit actors store only a role and run; the Inbox and task history name
// the agent that acted (bootstrap seeds Juno as the PM, Atlas and Vera)
describe('agent names on activity', () => {
  let t: TestApp

  beforeEach(async () => {
    t = await createTestApp('pglite')
  })

  afterEach(async () => {
    await t?.close()
  })

  async function setup() {
    const project = await t.createProject({ name: 'Names', prefix: 'NAM', repository: 'cormacrw/test-app', defaultBranch: 'main' })
    expect((await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })).status).toBe(200)
    const task = await t.createTask(project.slug, { title: 'Named' })
    await t.db.update(tasks).set({ prNumber: 7, prUrl: 'https://github.com/cormacrw/test-app/pull/7' }).where(eq(tasks.id, task.id))
    const agentId = async (name: string) => (await t.db.select({ id: agents.id }).from(agents).where(eq(agents.name, name)))[0]!.id
    const run = async (name: string, role: 'developer' | 'reviewer') =>
      (await t.db.insert(runs).values({ agentId: await agentId(name), projectId: project.id, taskId: task.id, role, state: 'completed', startedAt: new Date(), endedAt: new Date() }).returning())[0]!.id
    const developerRun = await run('Atlas', 'developer')
    const reviewerRun = await run('Vera', 'reviewer')
    const transition = (actor: Actor, event: string, minutes: number) =>
      ({ projectId: project.id, taskId: task.id, actor, action: 'task.transition', detail: { event, from: 'in_progress', to: 'agent_review' }, createdAt: new Date(Date.now() - minutes * 60_000) })
    const entries = await t.db.insert(auditLog).values([
      transition({ kind: 'agent', role: 'developer', runId: developerRun }, 'pr_opened', 5),
      transition({ kind: 'agent', role: 'reviewer', runId: reviewerRun }, 'merged', 4),
      // A run that's gone, and one whose id isn't a run's at all
      transition({ kind: 'agent', role: 'developer', runId: '00000000-0000-4000-8000-000000000009' }, 'pr_updated', 3),
      transition({ kind: 'agent', role: 'designer', runId: 'r-old' }, 'design_submitted', 2),
      transition({ kind: 'human', userId: 'user-1', viaPm: { sessionId: 's1', runId: 'r-pm' } }, 'pr_rebased', 1),
      transition({ kind: 'agent', role: 'pm', runId: 'r-pm' }, 'commit_submitted', 0),
      { projectId: project.id, actor: { kind: 'human', userId: 'user-1', viaPm: { sessionId: 's1', runId: 'r-pm' } }, action: 'pm.action_confirmed', detail: { summary: 'Paused NAM-1', sessionId: 's1' } }
    ]).returning()
    // The audit entry's ID, by transition event or action
    const entry = (key: string) => String(entries.find(e => (e.detail as { event?: string }).event === key || e.action === key)!.id)
    return { project, task, entry }
  }

  it('sends Inbox events as the agent that ran them, the PM for confirmed actions, or the role label', async () => {
    const { entry } = await setup()
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const sender = (id: string) => inbox.activity.find(i => i.id === id)?.sender
    expect(sender(entry('pr_opened'))).toEqual({ name: 'Atlas', role: 'developer' })
    expect(sender(entry('merged'))).toEqual({ name: 'Vera', role: 'reviewer' })
    // A run that's gone or unknown falls back to the role
    expect(sender(entry('pr_updated'))).toEqual({ name: expect.any(String), role: 'developer' })
    expect(sender(entry('pr_updated'))?.name).not.toBe('Atlas')
    expect(sender(entry('design_submitted'))).toEqual({ name: expect.any(String), role: 'designer' })
    expect(sender(entry('pr_rebased'))).toEqual({ name: 'Juno', role: 'pm' })
    expect(sender(entry('commit_submitted'))).toEqual({ name: 'Juno', role: 'pm' })
    expect(sender(`pm-${entry('pm.action_confirmed')}`)).toEqual({ name: 'Juno', role: 'pm' })
  })

  it('names the agent on each task history entry, or null when it is gone', async () => {
    const { project, task } = await setup()
    const history = await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}/history`).then(r => r.json()) as AuditEntry[]
    const names = history.filter(e => e.action === 'task.transition').map(e => [e.detail.event, e.agentName])
    expect(names).toEqual([['pr_opened', 'Atlas'], ['merged', 'Vera'], ['pr_updated', null], ['design_submitted', null], ['pr_rebased', 'Juno'], ['commit_submitted', 'Juno']])
    expect(history.find(e => e.action === 'task.created')?.agentName).toBeNull()
  })

  it('falls back to the PM role label when there is no PM agent', async () => {
    const { entry } = await setup()
    // Juno is Reins' agent (D36)
    await t.db.delete(schema.reinsAgent)
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const sender = inbox.activity.find(i => i.id === entry('pr_rebased'))?.sender
    expect(sender).toEqual({ name: expect.any(String), role: 'pm' })
    expect(sender?.name).not.toBe('Juno')
  })
})

const SERVER: Actor = { kind: 'system', component: 'server' }
const RUN = '00000000-0000-4000-8000-000000000001'

describe('causingRunId', () => {
  const transition = (event: unknown, actor: Actor = SERVER) => causingRunId({ actor, action: 'task.transition', detail: { event, runId: RUN, from: 'in_progress', to: 'agent_review' } })

  it.each(['pr_opened', 'pr_updated', 'pr_rebased', 'commit_submitted', 'findings_reported', 'design_submitted', 'review_approved', 'approval_carried', 'changes_requested', 'blocked', 'stuck'])('credits the run for %s', (event) => {
    expect(transition(event)).toBe(RUN)
  })

  it.each(['run_failed', 'merged', 'integrated', 'ci_failed', 'base_conflict', 'head_moved', 'merge_failed', 'pr_closed', 'dependency_deleted', 'require_human_check', 'some_future_event'])('leaves %s with the server', (event) => {
    expect(transition(event)).toBeNull()
  })

  it('credits a claim, and a run that ended with a reported outcome', () => {
    expect(causingRunId({ actor: { kind: 'system', component: 'scheduler' }, action: 'task.claimed', detail: { runId: RUN } })).toBe(RUN)
    expect(causingRunId({ actor: SERVER, action: 'run.ended', detail: { runId: RUN, state: 'completed', outcome: 'pr_opened' } })).toBe(RUN)
  })

  it.each([
    { state: 'failed', outcome: 'failed' },
    { state: 'interrupted', outcome: null },
    { state: 'completed', outcome: 'rate_limited' },
    { state: 'completed', outcome: null }
  ])('leaves a run that ended $state ($outcome) with the server', (end) => {
    expect(causingRunId({ actor: SERVER, action: 'run.ended', detail: { runId: RUN, ...end } })).toBeNull()
  })

  it('leaves other actions, other actors and entries without a run alone', () => {
    expect(causingRunId({ actor: SERVER, action: 'rebase.verified', detail: { runId: RUN } })).toBeNull()
    expect(causingRunId({ actor: SERVER, action: 'task.transition', detail: { event: 'review_approved', headSha: null } })).toBeNull()
    expect(transition('stuck', { kind: 'human', userId: 'u1' })).toBeNull()
    // A human's transition stores its whole input as the event
    expect(transition({ type: 'resolve', to: 'ready' })).toBeNull()
  })
})

describe('entries the server recorded for an agent', () => {
  let t: TestApp

  beforeEach(async () => {
    t = await createTestApp('pglite')
  })

  afterEach(async () => {
    await t?.close()
  })

  async function setup() {
    const project = await t.createProject({ name: 'Credit', prefix: 'CRE', repository: 'cormacrw/test-app', defaultBranch: 'main' })
    expect((await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true })).status).toBe(200)
    const task = await t.createTask(project.slug, { title: 'Credited' })
    const agentId = async (name: string) => (await t.db.select({ id: agents.id }).from(agents).where(eq(agents.name, name)))[0]!.id
    const run = async (name: string, role: 'developer' | 'reviewer') =>
      (await t.db.insert(runs).values({ agentId: await agentId(name), projectId: project.id, taskId: task.id, role, state: 'completed', startedAt: new Date(), endedAt: new Date() }).returning())[0]!
    const developer = await run('Atlas', 'developer')
    const reviewer = await run('Vera', 'reviewer')
    let minutes = 60
    const row = (action: string, detail: Record<string, unknown>, actor: Actor = SERVER) =>
      ({ projectId: project.id, taskId: task.id, actor, action, detail, createdAt: new Date(Date.now() - minutes-- * 60_000) })
    return { project, task, developer, reviewer, row }
  }

  const history = async (project: { slug: string }, task: { number: number }) =>
    await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}/history`).then(r => r.json()) as AuditEntry[]

  it('shows the agent whose run caused each entry, and Corral for what the server did alone', async () => {
    const { project, task, developer, reviewer, row } = await setup()
    await t.db.insert(auditLog).values([
      row('task.claimed', { runId: developer.id, agentId: developer.agentId, leaseEpoch: 1, from: 'ready', to: 'in_progress' }, { kind: 'system', component: 'scheduler' }),
      row('task.transition', { event: 'pr_opened', runId: developer.id, from: 'in_progress', to: 'agent_review' }),
      row('run.ended', { runId: developer.id, runNumber: developer.number, state: 'completed', outcome: 'pr_opened', error: null }),
      row('task.transition', { event: 'changes_requested', runId: reviewer.id, from: 'agent_review', to: 'in_progress' }),
      row('task.transition', { event: 'stuck', runId: developer.id, from: 'in_progress', to: 'blocked' }),
      row('task.transition', { event: 'review_approved', runId: reviewer.id, from: 'agent_review', to: 'merging' }),
      row('task.transition', { event: 'run_failed', runId: developer.id, error: 'crashed', from: 'in_progress', to: 'failed' }),
      row('run.ended', { runId: developer.id, runNumber: developer.number, state: 'interrupted', outcome: null, error: 'timed out' }),
      row('task.transition', { event: 'ci_failed', checks: ['check'], from: 'merging', to: 'in_progress' }),
      row('task.transition', { event: 'merged', pr: 7, mergeCommitSha: null, from: 'merging', to: 'done' }),
      // The run is gone
      row('task.transition', { event: 'blocked', runId: '00000000-0000-4000-8000-000000000009', from: 'in_progress', to: 'blocked' }),
      row('task.transition', { event: { type: 'resolve', to: 'ready' }, from: 'blocked', to: 'ready' }, { kind: 'human', userId: 'user-1' })
    ])
    const stored = await t.db.select().from(auditLog).where(eq(auditLog.taskId, task.id))
    const shown = (await history(project, task)).filter(e => e.action !== 'task.created')
      .map(e => [e.action === 'task.transition' && typeof e.detail.event === 'string' ? e.detail.event : e.action, e.actor.kind === 'agent' ? e.actor.role : e.actor.kind, e.agentName])
    expect(shown).toEqual([
      ['task.claimed', 'developer', 'Atlas'],
      ['pr_opened', 'developer', 'Atlas'],
      ['run.ended', 'developer', 'Atlas'],
      ['changes_requested', 'reviewer', 'Vera'],
      ['stuck', 'developer', 'Atlas'],
      ['review_approved', 'reviewer', 'Vera'],
      ['run_failed', 'system', null],
      ['run.ended', 'system', null],
      ['ci_failed', 'system', null],
      ['merged', 'system', null],
      ['blocked', 'system', null],
      ['task.transition', 'human', null]
    ])
    const claim = (await history(project, task)).find(e => e.action === 'task.claimed')!
    expect(claim.actor).toEqual({ kind: 'agent', role: 'developer', runId: developer.id })
    // Reading attributes; nothing is rewritten
    expect(await t.db.select().from(auditLog).where(eq(auditLog.taskId, task.id))).toEqual(stored)
    expect(stored.filter(r => r.actor.kind === 'agent')).toEqual([])
  })

  it.each(['blocked', 'stuck'])('sends the Inbox item of a task an agent reported %s as that agent, like its history', async (event) => {
    const { project, task, developer, reviewer, row } = await setup()
    await t.db.update(tasks).set({ status: 'blocked', statusReason: 'Which API?' }).where(eq(tasks.id, task.id))
    await t.db.insert(auditLog).values(row('task.transition', { event, runId: developer.id, from: 'in_progress', to: 'blocked' }))
    // A later run by someone else doesn't take the item over
    expect(reviewer.number).toBeGreaterThan(developer.number)
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const item = inbox.needsYou.find(i => i.taskId === task.id)
    const entry = (await history(project, task)).find(e => e.detail.event === event)!
    expect(item?.sender).toEqual({ name: 'Atlas', role: 'developer' })
    expect(entry.agentName).toBe(item?.sender.name)
  })

  it('sends Inbox activity for a submission as the developer and a merge as Corral', async () => {
    const { task, developer, row } = await setup()
    const [opened, merged] = await t.db.insert(auditLog).values([
      row('task.transition', { event: 'pr_opened', runId: developer.id, from: 'in_progress', to: 'agent_review' }),
      row('task.transition', { event: 'merged', pr: 7, mergeCommitSha: null, from: 'merging', to: 'done' })
    ]).returning()
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const sender = (id: number) => inbox.activity.find(i => i.id === String(id) && i.taskId === task.id)?.sender
    expect(sender(opened!.id)).toEqual({ name: 'Atlas', role: 'developer' })
    expect(sender(merged!.id)).toEqual({ name: 'Corral', role: 'system' })
  })
})
