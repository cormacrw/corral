import type { Actor } from '@corral/core'
import { eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import type { Database, DatabaseHandle } from './client.ts'
import { designCatalogBuilds, designProjects, designSessionLeases, designSessions, designTurns } from './schema/design.ts'
import { acceptanceCriteria, evidence, agents, attachments, deliveryDependencies, planDeliveries, planTasks, plans, messages, conversations, projects, runs, taskDependencies, tasks, users } from './schema.ts'
import { createTestDatabase, databaseFixture } from './testing.ts'

const human: Actor = { kind: 'human', userId: '00000000-0000-4000-8000-000000000001' }
// An unlisted parent task: a delivery with no number of its own
const parentRow = (projectId: string, title: string) => ({ projectId, title, status: 'parent' as const, type: 'task' as const, deliveryReviewMode: 'parent' as const, createdBy: human })

// The same checks run on PGlite everywhere and on Postgres when
// CORRAL_DATABASE_URL is set (CI), so the two drivers can't drift apart (D14)
describe.each([
  { driver: 'pglite' as const },
  { driver: 'postgres' as const }
])('schema on $driver', ({ driver }) => {
  let handle: DatabaseHandle
  let db: Database

  databaseFixture(driver, async () => {
    const opened = driver === 'pglite' ? await createTestDatabase('pglite') : await createTestDatabase('postgres')
    if (!opened) throw new Error('CORRAL_DATABASE_URL is set but no database was created')
    handle = opened
    db = handle.db
  })

  afterAll(async () => {
    await handle?.close()
  })

  let projectCount = 0
  async function insertProject(overrides: Partial<typeof projects.$inferInsert> = {}) {
    projectCount++
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    const [project] = await db.insert(projects).values({
      name: `Project ${projectCount}`,
      slug: `project-${projectCount}`,
      prefix: `P${letters[projectCount % 26]}${letters[Math.floor(projectCount / 26) % 26]}`,
      repository: `owner/repo-${projectCount}`,
      defaultBranch: 'main',
      ...overrides
    }).returning()
    return project!
  }

  async function insertTask(projectId: string, number: number) {
    const [task] = await db.insert(tasks).values({
      projectId,
      number,
      title: `Task ${number}`,
      type: 'task',
      createdBy: human
    }).returning()
    return task!
  }

  // Postgres wraps the constraint error; the constraint name is on the cause
  async function expectViolation(promise: Promise<unknown>, constraint: string) {
    const error = await promise.then(() => null, (e: unknown) => e)
    expect(error, `expected ${constraint} to be violated`).not.toBeNull()
    const cause = (error as { cause?: { constraint?: string } }).cause
    expect(cause?.constraint ?? String(error)).toContain(constraint)
  }

  it('requires both avatar columns on inserts and updates for users and agents', async () => {
    for (const table of [users, agents]) {
      const base = { name: 'Avatar owner', role: 'developer' as const }
      const constraint = table === users ? 'users_avatar_paired' : 'agents_avatar_paired'
      await expectViolation(db.insert(table).values({ ...base, avatarBlob: 'image' }), constraint)
      await expectViolation(db.insert(table).values({ ...base, avatarContentType: 'image/png' }), constraint)
      const [row] = await db.insert(table).values(base).returning()
      await db.update(table).set({ avatarBlob: 'image', avatarContentType: 'image/png' }).where(eq(table.id, row!.id))
      await expectViolation(db.update(table).set({ avatarBlob: null }).where(eq(table.id, row!.id)), constraint)
      await expectViolation(db.update(table).set({ avatarContentType: null }).where(eq(table.id, row!.id)), constraint)
      await db.update(table).set({ avatarBlob: 'replacement', avatarContentType: 'image/jpeg' }).where(eq(table.id, row!.id))
      await db.update(table).set({ avatarBlob: null, avatarContentType: null }).where(eq(table.id, row!.id))
    }
  })

  it('checks approval tuples and preserves approval when superseded', async () => {
    const project = await insertProject()
    const [session] = await db.insert(conversations).values({ projectId: project.id, title: 'Plan', createdBy: human }).returning()
    const base = { sessionId: session!.id, projectId: project.id, title: 'Plan', version: 1 }
    const insert = (values: Partial<typeof plans.$inferInsert>) => db.insert(plans).values({ ...base, ...values })
    await expectViolation(insert({ status: 'approved' }), 'plans_approval_tuple')
    await expectViolation(insert({ status: 'approved', approvedBy: human }), 'plans_approval_tuple')
    await expectViolation(insert({ status: 'approved', approvedAt: new Date() }), 'plans_approval_tuple')
    await expectViolation(insert({ approvedBy: human }), 'plans_approval_tuple')
    const approvedAt = new Date('2026-10-30T12:00:00Z')
    const [approved] = await db.insert(plans).values({ ...base, status: 'approved', approvedBy: human, approvedAt }).returning()
    await expectViolation(db.update(plans).set({ approvedAt: null }).where(eq(plans.id, approved!.id)), 'plans_approval_tuple')
    await db.update(plans).set({ status: 'superseded' }).where(eq(plans.id, approved!.id))
    expect((await db.select().from(plans).where(eq(plans.id, approved!.id)))[0]).toMatchObject({ status: 'superseded', approvedBy: human, approvedAt })
    await insert({ version: 2, status: 'superseded' })
    await insert({ version: 3, status: 'discarded' })
  })

  it('allows staged revisions on active diffs and retains nullable deleted references', async () => {
    const project = await insertProject()
    const task = await insertTask(project.id, 1)
    const [delivery] = await db.insert(tasks).values(parentRow(project.id, 'Delivery')).returning()
    const [session] = await db.insert(conversations).values({ projectId: project.id, title: 'Plan', createdBy: human }).returning()
    const [plan] = await db.insert(plans).values({ sessionId: session!.id, projectId: project.id, parentId: delivery!.id, version: 1, title: 'Plan' }).returning()
    const revision = { title: 'Staged', description: '', type: 'task' as const, priority: 'medium' as const, humanReview: false, acceptanceCriteria: [], parentId: delivery!.id, dependsOn: [] }
    for (const change of ['added', 'changed', 'unchanged'] as const) {
      await db.insert(planTasks).values({ planId: plan!.id, key: change, taskId: task.id, change, position: 0, revision })
    }
    await expectViolation(db.insert(planTasks).values({ planId: plan!.id, key: 'bad', change: 'removed', position: 0, revision }), 'plan_tasks_revision_change')
    await expectViolation(db.update(planTasks).set({ change: 'removed' }).where(eq(planTasks.key, 'added')), 'plan_tasks_revision_change')
    await db.insert(planTasks).values({ planId: plan!.id, key: 'removed', change: 'removed', position: 3 })
    await db.insert(planDeliveries).values({ planId: plan!.id, key: 'delivery', parentId: delivery!.id, position: 0 })
    await db.delete(tasks).where(eq(tasks.id, task.id))
    await db.delete(tasks).where(eq(tasks.id, delivery!.id))
    const items = await db.select().from(planTasks).where(eq(planTasks.planId, plan!.id))
    expect(items).toHaveLength(4)
    expect(items.every(item => item.taskId === null)).toBe(true)
    expect(items.filter(item => item.revision !== null)).toHaveLength(3)
    expect((await db.select().from(planDeliveries).where(eq(planDeliveries.planId, plan!.id)))[0]!.parentId).toBeNull()
  })

  it('keeps plan message roles, kinds and question fields consistent on new rows, without validating history', async () => {
    const project = await insertProject()
    const [session] = await db.insert(conversations).values({ projectId: project.id, title: 'Plan', createdBy: human }).returning()
    const message = (values: Partial<typeof messages.$inferInsert>) => db.insert(messages).values({ sessionId: session!.id, role: 'pm', text: 'Hello', ...values })

    await message({ role: 'human' })
    await message({ kind: 'error' })
    await message({ kind: 'question', recommendation: 'Yes', options: ['Yes', 'No'] })
    await expectViolation(message({ role: 'system' as 'pm' }), 'messages_role_kind')
    await expectViolation(message({ kind: 'note' as 'message' }), 'messages_role_kind')
    await expectViolation(message({ role: 'human', kind: 'question' }), 'messages_role_kind')
    await expectViolation(message({ role: 'human', recommendation: 'Yes' }), 'messages_question_fields')
    await expectViolation(message({ role: 'human', options: ['Yes', 'No'] }), 'messages_question_fields')
    await expectViolation(message({ kind: 'error', recommendation: 'Yes' }), 'messages_question_fields')

    const constraints = await db.execute(sql`
      select conname, convalidated from pg_constraint
      where conrelid = 'messages'::regclass and contype = 'c' order by conname`) as unknown as { rows: { conname: string, convalidated: boolean }[] }
    expect(constraints.rows).toEqual([
      { conname: 'messages_question_fields', convalidated: false },
      { conname: 'messages_role_kind', convalidated: false }
    ])
  })

  it('applies migrations to an empty database, each app\'s tables in its own schema (D35)', async () => {
    // Both drivers return { rows }; the shared Database type can't say so
    const result = await db.execute(sql`
      select table_schema, table_name from information_schema.tables
      where table_schema in ('public', 'corral', 'factory', 'reins', 'stable', 'library', 'design') order by table_schema, table_name`) as unknown as { rows: { table_schema: string, table_name: string }[] }
    const bySchema = Object.groupBy(result.rows, r => r.table_schema)
    expect(Object.fromEntries(Object.entries(bySchema).map(([schema, rows]) => [schema, rows!.map(r => r.table_name)]))).toEqual({
      corral: ['mcp_tokens', 'users'],
      factory: [
        'acceptance_criteria', 'agents', 'attachments', 'audit_log', 'comments', 'delivery_dependencies', 'delivery_review_rounds', 'deployments', 'design_session_heads', 'design_versions', 'evidence', 'inbox_messages', 'inbox_reads', 'perf_samples', 'plan_deliveries', 'plan_tasks', 'plans', 'pm_messages',
        'projects', 'pull_request_guides', 'reviews', 'runs', 'settings', 'task_dependencies', 'task_design_pins', 'task_integration_operations', 'task_submissions', 'tasks'
      ],
      design: ['catalog_builds', 'messages', 'projects', 'session_leases', 'sessions', 'turns', 'version_tasks', 'versions'],
      library: ['items', 'page_revisions', 'pages', 'projects', 'reads', 'sources', 'turns'],
      reins: ['agent', 'conversations', 'messages', 'turns'],
      stable: ['join_tokens', 'machines', 'pauses']
    })
  })

  it('keeps one active turn per session and one pending successor per build', async () => {
    await db.insert(designProjects).values({ key: 'app', name: 'App', repository: 'owner/app', defaultBranch: 'main' })
    const build = { project: 'app', commit: 'a', commitTitle: 'First' }
    await db.insert(designCatalogBuilds).values({ ...build, status: 'building' })
    await db.insert(designCatalogBuilds).values({ ...build, commit: 'b' })
    await expectViolation(db.insert(designCatalogBuilds).values(build), 'catalog_builds_active')

    const [first, second] = await db.insert(designSessions).values(['a', 'b'].map(branch => ({
      project: 'app', title: branch, branch, designer: 'designer'
    }))).returning()
    const turn = { sessionId: first!.id, number: 1 }
    const [running] = await db.insert(designTurns).values({ ...turn, status: 'running' }).returning()
    await expectViolation(db.insert(designTurns).values({ ...turn, number: 2 }), 'design_active_turn')
    const lease = { turnId: running!.id, runner: 'runner', epoch: 1, expiresAt: new Date() }
    await db.insert(designSessionLeases).values({ ...lease, sessionId: first!.id })
    await expectViolation(db.insert(designSessionLeases).values({ ...lease, sessionId: second!.id }), 'session_leases_session_id_turn_id')
  })

  it('constrains delivery dependencies and cascades deletion of either delivery', async () => {
    const project = await insertProject()
    const [a, b, c] = await db.insert(tasks).values(['A', 'B', 'C'].map(title => parentRow(project.id, title))).returning()
    const edge = { projectId: project.id, parentId: b!.id, dependsOnParentId: a!.id }
    await db.insert(deliveryDependencies).values(edge)
    await expectViolation(db.insert(deliveryDependencies).values(edge), 'delivery_dependencies_parent_id_depends_on_parent_id_pk')
    await expectViolation(db.insert(deliveryDependencies).values({ projectId: project.id, parentId: a!.id, dependsOnParentId: a!.id }), 'delivery_dependencies_not_self')
    await db.delete(tasks).where(eq(tasks.id, a!.id))
    expect(await db.select().from(deliveryDependencies).where(eq(deliveryDependencies.parentId, b!.id))).toEqual([])
    await db.insert(deliveryDependencies).values({ projectId: project.id, parentId: b!.id, dependsOnParentId: c!.id })
    await db.delete(tasks).where(eq(tasks.id, b!.id))
    expect(await db.select().from(deliveryDependencies).where(eq(deliveryDependencies.dependsOnParentId, c!.id))).toEqual([])
  })

  it('fills in project defaults', async () => {
    const project = await insertProject()
    expect(project).toMatchObject({
      nextTaskNumber: 1,
      mergeMethod: 'squash',
      requiredChecks: [],
      paused: false,
      humanReviewDefault: false,
      reviewRoundCap: 5,
      failedRunCap: 3
    })
  })

  it('lets only one project use a repository (D13)', async () => {
    await insertProject({ repository: 'owner/shared' })
    await expectViolation(insertProject({ repository: 'owner/shared' }), 'projects_repository_unique')
  })

  it('keeps task ID prefixes unique and 2–5 capital letters (D13)', async () => {
    await insertProject({ prefix: 'COR' })
    await expectViolation(insertProject({ prefix: 'COR' }), 'projects_prefix_unique')
    await expectViolation(insertProject({ prefix: 'cor' }), 'projects_prefix_format')
    await expectViolation(insertProject({ prefix: 'TOOLONG' }), 'projects_prefix_format')
  })

  it('numbers tasks per project', async () => {
    const a = await insertProject()
    const b = await insertProject()
    await insertTask(a.id, 1)
    await insertTask(b.id, 1)
    await expectViolation(insertTask(a.id, 1), 'tasks_project_number_unique')
  })

  it('starts tasks in Backlog with no lease', async () => {
    const task = await insertTask((await insertProject()).id, 1)
    expect(task).toMatchObject({
      status: 'backlog',
      priority: 'medium',
      reviewRounds: 0,
      failedRuns: 0,
      leaseEpoch: 0,
      leaseRunId: null,
      createdBy: human
    })
  })

  it('requires reasons only for blocked and failed tasks, including direct writes', async () => {
    const task = await insertTask((await insertProject()).id, 1)
    for (const status of ['blocked', 'failed'] as const) {
      for (const statusReason of [null, '', ' ', '\t\r\n', '\u00a0\u2003\ufeff']) {
        await expectViolation(db.update(tasks).set({ status, statusReason }).where(eq(tasks.id, task.id)), 'tasks_status_reason')
      }
      await db.update(tasks).set({ status, statusReason: 'Human decision needed' }).where(eq(tasks.id, task.id))
      await expectViolation(db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, task.id)), 'tasks_status_reason')
      await db.update(tasks).set({ status: 'ready', statusReason: null }).where(eq(tasks.id, task.id))
    }
  })

  it('requires complete PR pairs without requiring a PR or a lease for a status', async () => {
    const task = await insertTask((await insertProject()).id, 1)
    await expectViolation(db.update(tasks).set({ prNumber: 123 }).where(eq(tasks.id, task.id)), 'tasks_pr_complete')
    await expectViolation(db.update(tasks).set({ prUrl: 'https://github.com/cormacrw/test-app/pull/123' }).where(eq(tasks.id, task.id)), 'tasks_pr_complete')
    await db.update(tasks).set({ prNumber: 123, prUrl: 'https://github.com/cormacrw/test-app/pull/123' }).where(eq(tasks.id, task.id))
    await expectViolation(db.update(tasks).set({ prNumber: null }).where(eq(tasks.id, task.id)), 'tasks_pr_complete')
    await db.update(tasks).set({ status: 'in_progress', prNumber: null, prUrl: null }).where(eq(tasks.id, task.id))
    expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]).toMatchObject({ status: 'in_progress', leaseRunId: null })
    for (const type of ['spike', 'design'] as const) {
      await db.update(tasks).set({ status: 'merged', type }).where(eq(tasks.id, task.id))
      expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]).toMatchObject({ status: 'merged', type, prNumber: null, prUrl: null })
    }
  })

  it('rejects a half-set lease', async () => {
    const project = await insertProject()
    const task = await insertTask(project.id, 1)
    const [agent] = await db.insert(agents).values({ name: `Atlas ${project.id}`, role: 'developer' }).returning()
    const [run] = await db.insert(runs).values({ agentId: agent!.id, projectId: project.id, taskId: task.id, role: 'developer' }).returning()

    await expectViolation(
      db.update(tasks).set({ leaseRunId: run!.id }).where(eq(tasks.id, task.id)),
      'tasks_lease_complete'
    )
    const [leased] = await db.update(tasks)
      .set({ leaseRunId: run!.id, leaseRole: 'developer', leaseExpiresAt: new Date(), leaseEpoch: 1 })
      .where(eq(tasks.id, task.id))
      .returning()
    expect(leased).toMatchObject({ leaseRunId: run!.id, leaseEpoch: 1 })
    expect(run!.number).toBeGreaterThan(0)
  })

  it('requires a task for every run except PM turns', async () => {
    const project = await insertProject()
    const [agent] = await db.insert(agents).values({ name: `Juno ${project.id}`, role: 'pm' }).returning()
    await db.insert(runs).values({ agentId: agent!.id, projectId: project.id, role: 'pm' })
    await expectViolation(
      db.insert(runs).values({ agentId: agent!.id, projectId: project.id, role: 'developer' }),
      'runs_task_unless_pm'
    )
  })

  describe('run lifecycle', () => {
    const endedAt = new Date()
    async function context() {
      const project = await insertProject()
      const task = await insertTask(project.id, 1)
      const [pm] = await db.insert(agents).values({ name: `Juno ${project.id}`, role: 'pm' }).returning()
      const [developer] = await db.insert(agents).values({ name: `Atlas ${project.id}`, role: 'developer' }).returning()
      const [reviewer] = await db.insert(agents).values({ name: `Vera ${project.id}`, role: 'reviewer' }).returning()
      const [delivery] = await db.insert(tasks).values(parentRow(project.id, 'Delivery')).returning()
      return {
        parentId: delivery!.id,
        pmRun: { agentId: pm!.id, projectId: project.id, role: 'pm' as const },
        developerRun: { agentId: developer!.id, projectId: project.id, taskId: task.id, role: 'developer' as const },
        reviewerRun: { agentId: reviewer!.id, projectId: project.id, taskId: task.id, role: 'reviewer' as const }
      }
    }

    it('rejects a running run with an end time, and an ended run without one', async () => {
      const { developerRun } = await context()
      await expectViolation(db.insert(runs).values({ ...developerRun, state: 'running', endedAt }), 'runs_ended_at_matches_state')
      await expectViolation(db.insert(runs).values({ ...developerRun, state: 'completed' }), 'runs_ended_at_matches_state')
    })

    it('rejects an outcome on a run that has not ended', async () => {
      const { developerRun } = await context()
      await expectViolation(db.insert(runs).values({ ...developerRun, state: 'running', outcome: 'pr_opened' }), 'runs_outcome_only_when_ended')
    })

    it('rejects an outcome from another role', async () => {
      const { developerRun, reviewerRun, pmRun } = await context()
      const ended = { state: 'completed' as const, endedAt }
      await expectViolation(db.insert(runs).values({ ...developerRun, ...ended, outcome: 'approved' }), 'runs_outcome_matches_role')
      await expectViolation(db.insert(runs).values({ ...reviewerRun, ...ended, outcome: 'pr_opened' }), 'runs_outcome_matches_role')
      await expectViolation(db.insert(runs).values({ ...pmRun, ...ended, outcome: 'stuck' }), 'runs_outcome_matches_role')
    })

    it('gives a designer run the outcomes and context of a design author', async () => {
      const { developerRun, parentId } = await context()
      const designerRun = { ...developerRun, role: 'designer' as const }
      const ended = { state: 'completed' as const, endedAt }
      await db.insert(runs).values({ ...designerRun, ...ended, outcome: 'design_submitted' })
      await expectViolation(db.insert(runs).values({ ...designerRun, ...ended, outcome: 'pr_opened' }), 'runs_outcome_matches_role')
      await expectViolation(db.insert(runs).values({ ...designerRun, parentId }), 'runs_role_context')
    })

    it('rejects a run outside its role\'s context', async () => {
      const { developerRun, reviewerRun, pmRun, parentId } = await context()
      // PM recovery turns are linked to the task for its run history.
      await db.insert(runs).values({ ...pmRun, taskId: developerRun.taskId })
      await expectViolation(db.insert(runs).values({ ...pmRun, parentId }), 'runs_role_context')
      await expectViolation(db.insert(runs).values({ ...developerRun, parentId }), 'runs_role_context')
      await expectViolation(db.insert(runs).values({ ...reviewerRun, parentId }), 'runs_role_context')
    })

    it('keeps outcome-less endings, null reset times and deleted session refs legal', async () => {
      const { developerRun, reviewerRun, pmRun, parentId } = await context()
      await db.insert(runs).values([
        { ...pmRun, state: 'completed', endedAt, planSessionId: null },
        { ...pmRun, state: 'interrupted', endedAt },
        { ...pmRun, state: 'failed', outcome: 'failed', endedAt },
        { ...pmRun, state: 'completed', outcome: 'rate_limited', rateLimitResetAt: null, endedAt },
        { ...developerRun, state: 'interrupted', endedAt },
        { ...reviewerRun, state: 'completed', outcome: 'blocked', endedAt },
        { ...reviewerRun, taskId: null, parentId, state: 'completed', outcome: 'approved', endedAt }
      ])
    })
  })

  it('rejects a task depending on itself', async () => {
    const task = await insertTask((await insertProject()).id, 1)
    await expectViolation(
      db.insert(taskDependencies).values({ projectId: task.projectId, taskId: task.id, dependsOnId: task.id }),
      'task_dependencies_not_self'
    )
  })

  it('scopes runs, plans and evidence while preserving deletion semantics', async () => {
    const [a, b] = [await insertProject(), await insertProject()]
    const [ta, tb, other] = [await insertTask(a.id, 1), await insertTask(b.id, 1), await insertTask(a.id, 2)]
    const [agent] = await db.insert(agents).values({ name: 'Ownership', role: 'developer' }).returning()
    const run = { projectId: a.id, taskId: ta.id, agentId: agent!.id, role: 'developer' as const }
    await expectViolation(db.insert(runs).values({ ...run, taskId: tb.id }), 'runs_task_same_project_fk')
    const [r] = await db.insert(runs).values(run).returning()
    await expectViolation(db.update(runs).set({ projectId: b.id }).where(eq(runs.id, r!.id)), 'runs_task_same_project_fk')
    await expectViolation(db.update(tasks).set({ projectId: b.id, number: 9 }).where(eq(tasks.id, ta.id)), 'runs_task_same_project_fk')
    const [session] = await db.insert(conversations).values({ projectId: a.id, title: 'S', createdBy: human }).returning()
    const plan = { projectId: a.id, sessionId: session!.id, title: 'P', version: 1 }
    await expectViolation(db.insert(plans).values({ ...plan, projectId: b.id }), 'plans_session_same_project_fk')
    const [p] = await db.insert(plans).values(plan).returning()
    await expectViolation(db.update(plans).set({ projectId: b.id }).where(eq(plans.id, p!.id)), 'plans_session_same_project_fk')
    await expectViolation(db.update(conversations).set({ projectId: b.id }).where(eq(conversations.id, session!.id)), 'plans_session_same_project_fk')
    // A global session plans for any project, and PM runs need no project
    const [global] = await db.insert(conversations).values({ title: 'Global', createdBy: human }).returning()
    await db.insert(plans).values([{ ...plan, sessionId: global!.id }, { ...plan, sessionId: global!.id, projectId: b.id, version: 2 }])
    await expectViolation(db.update(conversations).set({ projectId: a.id }).where(eq(conversations.id, global!.id)), 'plans_session_same_project_fk')
    await db.insert(runs).values({ projectId: null, agentId: agent!.id, role: 'pm', planSessionId: global!.id })
    const criteria = await db.insert(acceptanceCriteria).values([ta, tb, other].map(t => ({ taskId: t.id, text: 'Criterion', position: 0 }))).returning()
    const base = { taskId: ta.id, runId: r!.id, round: 0, kind: 'note' as const, note: 'Proof', size: 0 }
    for (const c of criteria.slice(1)) {
      await expectViolation(db.insert(evidence).values({ ...base, criterionId: c.id }), 'evidence_criterion_same_task_fk')
    }
    for (const criterionId of [criteria[0]!.id, randomUUID()]) {
      await expectViolation(db.insert(evidence).values({ ...base, taskId: null, criterionId }), 'evidence_criterion_requires_task')
    }
    await db.insert(evidence).values({ ...base, taskId: null })
    const [e] = await db.insert(evidence).values({ ...base, criterionId: criteria[0]!.id }).returning()
    await expectViolation(db.update(evidence).set({ taskId: null }).where(eq(evidence.id, e!.id)), 'evidence_criterion_requires_task')
    await expectViolation(db.update(evidence).set({ taskId: other.id }).where(eq(evidence.id, e!.id)), 'evidence_criterion_same_task_fk')
    await expectViolation(db.update(acceptanceCriteria).set({ taskId: other.id }).where(eq(acceptanceCriteria.id, criteria[0]!.id)), 'evidence_criterion_same_task_fk')
    await db.delete(acceptanceCriteria).where(eq(acceptanceCriteria.id, criteria[0]!.id))
    expect((await db.select().from(evidence).where(eq(evidence.id, e!.id)))[0]).toMatchObject({ taskId: ta.id, criterionId: null })
    await db.insert(evidence).values(base)
    const [pm] = await db.insert(runs).values({ projectId: a.id, agentId: agent!.id, role: 'pm', planSessionId: session!.id }).returning()
    await db.delete(conversations).where(eq(conversations.id, session!.id))
    expect(await db.select().from(plans).where(eq(plans.id, p!.id))).toEqual([])
    expect((await db.select().from(runs).where(eq(runs.id, pm!.id)))[0]).toMatchObject({ planSessionId: null, taskId: null })
    await db.update(runs).set({ summary: 'Session deleted' }).where(eq(runs.id, pm!.id))
    await db.delete(tasks).where(eq(tasks.id, ta.id))
    expect(await db.select().from(runs).where(eq(runs.id, r!.id))).toEqual([])
    expect(await db.select().from(evidence).where(eq(evidence.id, e!.id))).toEqual([])
    const [fresh] = await db.insert(runs).values({ ...run, taskId: other.id }).returning()
    await db.insert(evidence).values({ ...base, taskId: other.id, runId: fresh!.id })
    const [next] = await db.insert(conversations).values({ projectId: a.id, title: 'New', createdBy: human }).returning()
    await db.insert(plans).values({ ...plan, sessionId: next!.id })
    await db.delete(projects).where(eq(projects.id, a.id))
  })

  it('keeps delivery membership and dependency edges inside one project', async () => {
    const [a, b] = [await insertProject(), await insertProject()]
    const [deliveryA, otherDeliveryA] = await db.insert(tasks).values(['A1', 'A2'].map(title => parentRow(a.id, title))).returning()
    const [deliveryB] = await db.insert(tasks).values(parentRow(b.id, 'B')).returning()
    const [taskA, otherTaskA, taskB] = [await insertTask(a.id, 1), await insertTask(a.id, 2), await insertTask(b.id, 1)]

    await expectViolation(db.update(tasks).set({ parentId: deliveryB!.id }).where(eq(tasks.id, taskA.id)), 'tasks_parent_same_project_fk')
    await expectViolation(db.insert(tasks).values({ projectId: a.id, number: 3, parentId: deliveryB!.id, title: 'T', type: 'task', createdBy: human }), 'tasks_parent_same_project_fk')
    // Whichever project an edge claims, one of its ends is outside it
    for (const projectId of [a.id, b.id]) {
      await expectViolation(db.insert(taskDependencies).values({ projectId, taskId: taskA.id, dependsOnId: taskB.id }), projectId === a.id ? 'task_dependencies_depends_on_same_project_fk' : 'task_dependencies_task_same_project_fk')
      await expectViolation(db.insert(deliveryDependencies).values({ projectId, parentId: deliveryA!.id, dependsOnParentId: deliveryB!.id }), projectId === a.id ? 'delivery_dependencies_depends_on_same_project_fk' : 'delivery_dependencies_parent_same_project_fk')
    }
    // A task can't leave for another project with its delivery or edges behind
    await db.update(tasks).set({ parentId: deliveryA!.id }).where(eq(tasks.id, taskA.id))
    await expectViolation(db.update(tasks).set({ projectId: b.id, number: 9 }).where(eq(tasks.id, taskA.id)), 'tasks_parent_same_project_fk')

    // Tasks in different deliveries of one project can depend on each other
    await db.update(tasks).set({ parentId: otherDeliveryA!.id }).where(eq(tasks.id, otherTaskA.id))
    await db.insert(taskDependencies).values({ projectId: a.id, taskId: taskA.id, dependsOnId: otherTaskA.id })
    await db.insert(deliveryDependencies).values({ projectId: a.id, parentId: deliveryA!.id, dependsOnParentId: otherDeliveryA!.id })
  })

  it('nulls only the parent when a parent task goes, and cascades edges and projects', async () => {
    const project = await insertProject()
    const [delivery] = await db.insert(tasks).values(parentRow(project.id, 'E')).returning()
    const [first, second, third] = [await insertTask(project.id, 1), await insertTask(project.id, 2), await insertTask(project.id, 3)]
    await db.update(tasks).set({ parentId: delivery!.id }).where(eq(tasks.id, first.id))
    await db.insert(taskDependencies).values([
      { projectId: project.id, taskId: first.id, dependsOnId: second.id },
      { projectId: project.id, taskId: second.id, dependsOnId: third.id }
    ])

    await db.delete(tasks).where(eq(tasks.id, delivery!.id))
    const [kept] = await db.select().from(tasks).where(eq(tasks.id, first.id))
    expect(kept).toMatchObject({ parentId: null, projectId: project.id })

    // Either end of an edge
    await db.delete(tasks).where(eq(tasks.id, third.id))
    expect(await db.select().from(taskDependencies).where(eq(taskDependencies.taskId, second.id))).toEqual([])
    await db.delete(tasks).where(eq(tasks.id, first.id))
    expect(await db.select().from(taskDependencies).where(eq(taskDependencies.projectId, project.id))).toEqual([])

    // A whole project, with a delivery that still holds a task and an edge
    const [left, right] = await db.insert(tasks).values(['L', 'R'].map(title => parentRow(project.id, title))).returning()
    await db.insert(deliveryDependencies).values({ projectId: project.id, parentId: left!.id, dependsOnParentId: right!.id })
    await db.update(tasks).set({ parentId: left!.id }).where(eq(tasks.id, second.id))
    await db.delete(projects).where(eq(projects.id, project.id))
    expect(await db.select().from(tasks).where(eq(tasks.projectId, project.id))).toEqual([])
    expect(await db.select().from(deliveryDependencies).where(eq(deliveryDependencies.projectId, project.id))).toEqual([])
  })

  it('removes a project\'s attachments with the project', async () => {
    const project = await insertProject()
    const other = await insertProject()
    const file = { blob: 'a'.repeat(64), mimeType: 'image/png', fileName: 'shot.png', byteSize: 10, createdBy: human }
    await db.insert(attachments).values([{ projectId: project.id, ...file }, { projectId: project.id, ...file }, { projectId: other.id, ...file }])
    await db.delete(projects).where(eq(projects.id, project.id))
    expect(await db.select().from(attachments).where(eq(attachments.projectId, project.id))).toEqual([])
    expect(await db.select().from(attachments).where(eq(attachments.projectId, other.id))).toHaveLength(1)
  })
})
