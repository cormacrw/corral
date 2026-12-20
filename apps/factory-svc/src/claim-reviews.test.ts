import { requireDatabase } from '@corral/db/testing'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claimNextTask } from './claim.ts'
import { claimFixture } from './claim-fixture.ts'
import { createTestApp, type TestApp } from './test-app.ts'

const { agents, auditLog, runs, tasks } = schema

// Which review verdicts a reviewer's claim honours, and the claims that race.
// The rest of claimNextTask is in claim.test.ts
describe.each(['pglite', 'postgres'] as const)('claimNextTask on %s', (driver) => {
  let t: TestApp
  const { developer, taskRow } = claimFixture(driver, (app) => {
    t = app
  })

  async function recordedReview(task: { id: string, projectId: string }, round: number, headSha: string, verdict: 'approved' | 'changes_requested') {
    const agentId = await developer(2, { role: 'reviewer' })
    const [run] = await t.db.insert(runs).values({ agentId, projectId: task.projectId, taskId: task.id, role: 'reviewer', state: 'completed', endedAt: new Date(), leaseEpoch: 1 }).returning()
    await t.db.insert(schema.reviews).values({ taskId: task.id, runId: run!.id, round, headSha, verdict, summary: 'Recorded verdict', author: t.actor })
    return agentId
  }

  async function submission(task: { id: string, projectId: string }, createdAt: Date) {
    await t.db.insert(auditLog).values({
      taskId: task.id, projectId: task.projectId, actor: t.actor,
      action: 'task.transition', detail: { event: 'pr_updated', from: 'in_progress', to: 'agent_review' }, createdAt
    })
  }

  it.each(['changes_requested', 'approved'] as const)('ignores an earlier-round %s verdict on the same commit, including already stranded tasks', async (verdict) => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    // Persisted pre-fix state: no transition or resubmission is needed to recover.
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'same-head', reviewRounds: 1 }).where(eq(tasks.id, task.id))
    const reviewer = await recordedReview(task, 0, 'same-head', verdict)
    expect(await claimNextTask(t.db, reviewer)).toMatchObject({ taskId: task.id, status: 'agent_review' })
  })

  it.each(['changes_requested', 'approved'] as const)('does not repeat a current-round %s verdict on the current commit', async (verdict) => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'same-head', reviewRounds: 2 }).where(eq(tasks.id, task.id))
    const reviewer = await recordedReview(task, 2, 'same-head', verdict)

    expect(await claimNextTask(t.db, reviewer)).toBeNull()
    expect((await taskRow(project, task.number)).leaseRunId).toBeNull()
  })

  it.each(['changes_requested', 'approved'] as const)('claims persisted round-zero tasks resubmitted after an old %s verdict', async (verdict) => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    const reviewer = await recordedReview(task, 0, 'same-head', verdict)
    await t.db.update(schema.reviews).set({ createdAt: new Date('2026-10-28T12:00:00Z') }).where(eq(schema.reviews.taskId, task.id))
    await submission(task, new Date('2026-10-28T11:00:00Z'))
    await submission(task, new Date('2026-10-28T13:00:00Z'))
    // Existing state after Blocked → resolved → resubmitted. No new writes
    // or transition are needed between deployment and the scheduling pass.
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'same-head', reviewRounds: 0 }).where(eq(tasks.id, task.id))
    expect(await claimNextTask(t.db, reviewer)).toMatchObject({ taskId: task.id, status: 'agent_review' })
  })

  it.each(['changes_requested', 'approved'] as const)('suppresses a %s verdict since the latest submission, including equal timestamps', async (verdict) => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    const reviewer = await recordedReview(task, 0, 'same-head', verdict)
    const time = new Date('2026-10-28T12:00:00Z')
    await t.db.update(schema.reviews).set({ createdAt: time }).where(eq(schema.reviews.taskId, task.id))
    await submission(task, new Date('2026-10-28T11:00:00Z'))
    await submission(task, time)
    // Claims update updatedAt; unrelated audit entries must not reopen review.
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'same-head', reviewRounds: 0, updatedAt: new Date('2026-10-28T14:00:00Z') }).where(eq(tasks.id, task.id))
    await t.db.insert(auditLog).values({ taskId: task.id, projectId: project.id, actor: t.actor, action: 'task.transition', detail: { event: 'resolve' }, createdAt: new Date('2026-10-28T13:00:00Z') })
    expect(await claimNextTask(t.db, reviewer)).toBeNull()
  })

  it('keeps a mechanical base-update approval effective on the new head', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await submission(task, new Date('2026-10-28T11:00:00Z'))
    const reviewer = await recordedReview(task, 0, 'old-head', 'approved')
    const [approval] = await t.db.select().from(schema.reviews).where(eq(schema.reviews.taskId, task.id))
    // merge.ts copies the approval onto the mechanical head, retaining its round.
    await t.db.insert(schema.reviews).values({
      taskId: task.id, runId: approval!.runId, round: approval!.round,
      headSha: 'mechanical-head', verdict: 'approved', summary: 'Carried approval', author: t.actor,
      createdAt: new Date('2026-10-28T12:00:00Z')
    })
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'mechanical-head', reviewRounds: 0 }).where(eq(tasks.id, task.id))
    expect(await claimNextTask(t.db, reviewer)).toBeNull()
  })

  it('reviews a new commit even when the round already has a verdict on the old commit', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.db.update(tasks).set({ status: 'agent_review', headSha: 'new-head', reviewRounds: 2 }).where(eq(tasks.id, task.id))
    const reviewer = await recordedReview(task, 2, 'old-head', 'approved')

    expect(await claimNextTask(t.db, reviewer)).toMatchObject({ taskId: task.id })
  })
})

// PGlite runs one transaction at a time, so these only prove anything on
// Postgres (D14). They're the PRD's Phase 1 exit criterion.
describe('concurrent claims on postgres', () => {
  let t: TestApp

  beforeEach(async ({ skip }) => {
    requireDatabase('postgres', { skip })
    t = await createTestApp('postgres')
  })

  afterEach(async () => {
    await t?.close()
  })

  async function readyTasks(count: number) {
    const project = await t.createProject()
    for (let i = 1; i <= count; i++) {
      await t.createTask(project.slug)
      await t.request('POST', `/api/projects/${project.slug}/tasks/${i}/transitions`, { type: 'approve' })
    }
    return project
  }

  it('grants only one new lease for a kicked-back Ready task', async () => {
    const project = await readyTasks(1)
    const [task] = await t.db.update(tasks).set({ leaseEpoch: 2, reviewRounds: 1, branch: 'fix', prNumber: 7, prUrl: 'https://example.org/7' })
      .where(eq(tasks.projectId, project.id)).returning()
    const authors = await t.db.insert(agents).values(['A', 'B'].map(name => ({ name, role: 'developer' as const }))).returning()
    const claims = await Promise.all(authors.map(a => claimNextTask(t.db, a.id)))
    expect(claims.filter(Boolean)).toEqual([expect.objectContaining({ taskId: task!.id, leaseEpoch: 3 })])
    expect(await t.db.select().from(tasks).where(eq(tasks.id, task!.id))).toMatchObject([{ status: 'in_progress', branch: 'fix', prNumber: 7, reviewRounds: 1, leaseRunId: claims.find(Boolean)!.runId }])
  })

  it('never gives one task to two claims', async () => {
    const project = await readyTasks(10)
    const agentIds = await Promise.all([1, 2, 3, 4, 5].map(async (i) => {
      const [agent] = await t.db.insert(agents).values({ name: `Atlas race ${i}`, role: 'developer', concurrency: 10 }).returning()
      return agent!.id
    }))

    // 40 claims race for 10 tasks
    const claims = await Promise.all(Array.from({ length: 40 }, (_, i) => claimNextTask(t.db, agentIds[i % 5]!)))
    const won = claims.filter(c => c !== null)

    expect(won).toHaveLength(10)
    expect(new Set(won.map(c => c.taskId)).size).toBe(10)
    const rows = await t.db.select().from(tasks).where(eq(tasks.projectId, project.id))
    expect(rows.every(r => r.status === 'in_progress' && r.leaseEpoch === 1)).toBe(true)
    expect(await t.db.$count(runs, eq(runs.projectId, project.id))).toBe(10)
  })

  it('never exceeds an agent’s concurrency limit', async () => {
    await readyTasks(10)
    const [agent] = await t.db.insert(agents).values({ name: 'Atlas capped', role: 'developer', concurrency: 3 }).returning()

    const claims = await Promise.all(Array.from({ length: 10 }, () => claimNextTask(t.db, agent!.id)))
    expect(claims.filter(c => c !== null)).toHaveLength(3)
  })
})
