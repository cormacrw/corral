import { sql } from 'drizzle-orm'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { beforeOneTable, migrationFixture, migrationsBefore } from './migrations-fixture.ts'
import { requireDatabase } from './testing.ts'

describe('migrations', () => {
  const { cleanup, open, startServerOn } = migrationFixture()

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0046 refuses inconsistent historical rows without rewriting them on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0046_nostalgic_thanos')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, status, created_by)
      select id, 1, 'Needs a reason', 'task', 'blocked', '{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb from projects`)
    const id = (await db.execute(sql`select id from tasks`)).rows[0]!.id
    const failure = await migrate(beforeOneTable).catch((error: unknown) => error) as { cause?: Error }
    expect(failure.cause?.message).toContain(`Task metadata preflight failed. Repair status reasons or PR pairs for task IDs: ${id}`)
    expect((await db.execute(sql`select status_reason from tasks`)).rows).toEqual([{ status_reason: null }])
    await db.execute(sql`update tasks set status_reason = 'Which provider?', pr_number = 123`)
    await expect(migrate(beforeOneTable)).rejects.toThrow()
    await db.execute(sql`update tasks set pr_url = 'https://github.com/cormacrw/test-app/pull/123'`)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select status_reason, pr_number, pr_url from tasks`)).rows).toEqual([
      { status_reason: 'Which provider?', pr_number: 123, pr_url: 'https://github.com/cormacrw/test-app/pull/123' }
    ])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0047 checks old evidence before enforcing note/file shapes on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0047_evidence_shapes')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, 'T', 'task', '{"kind":"system","component":"server"}'::jsonb from projects`)
    await db.execute(sql`insert into agents (role, name) values ('developer', 'Dev')`)
    await db.execute(sql`insert into runs (task_id, project_id, agent_id, role) select t.id, t.project_id, a.id, 'developer' from tasks t, agents a`)
    await db.execute(sql`insert into evidence (task_id, run_id, round, kind, note, blob, file_name, content_type, size)
      select t.id, r.id, 0, k::evidence_kind, 'Existing evidence', 'blob', 'file', 'application/octet-stream', 42
      from tasks t, runs r, unnest(array['screenshot', 'video']) k`)
    await db.execute(sql`insert into evidence (task_id, run_id, round, kind, note, size)
      select t.id, r.id, 0, 'note', 'Explanation', 0 from tasks t, runs r`)
    const old = (await db.execute(sql`select * from evidence order by id`)).rows
    // Legacy-invalid evidence must stop the migration without silently rewriting it.
    await db.execute(sql`update evidence set note = E' \t\n' where kind = 'note'`)
    await expect(migrate(beforeOneTable)).rejects.toMatchObject({ cause: { message: expect.stringContaining('Evidence violates note/file invariant; inspect rows before migrating:') } })
    await db.execute(sql`update evidence set note = 'Explanation' where kind = 'note'`)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select * from evidence order by id`)).rows).toEqual(old)
    for (const change of [
      sql`note = E' \t\n'`, sql`note = chr(160)`, sql`note = chr(65279)`, sql`blob = 'x'`, sql`file_name = 'x'`, sql`content_type = 'x'`, sql`size = 1`, sql`size = -1`
    ]) {
      await expect(db.execute(sql`update evidence set ${change} where kind = 'note'`)).rejects.toThrow()
    }
    for (const change of [
      sql`blob = null`, sql`file_name = null`, sql`content_type = null`, sql`blob = ''`, sql`file_name = ' '`, sql`content_type = E'\t'`, sql`file_name = chr(160)`, sql`content_type = chr(65279)`, sql`size = -1`
    ]) {
      await expect(db.execute(sql`update evidence set ${change} where kind <> 'note'`)).rejects.toThrow()
    }
    await db.execute(sql`update evidence set size = 0 where kind <> 'note'`)
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0048 reports all inconsistent avatars and preserves them on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0048_chunky_peter_parker')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    const userId = '00000000-0000-4000-8000-000000000001'
    const agentId = '00000000-0000-4000-8000-000000000002'
    await db.execute(sql`insert into users (id, name, avatar_blob) values (${userId}, 'Human', 'keep-image')`)
    await db.execute(sql`insert into agents (id, name, role, avatar_content_type) values (${agentId}, 'Agent', 'developer', 'image/png')`)
    const error = await migrate(beforeOneTable).then(() => null, (e: unknown) => e)
    expect(error).not.toBeNull()
    const cause = (error as { cause?: Error }).cause ?? error
    expect(String(cause)).toContain('Inconsistent avatars:')
    expect(String(cause)).toContain(userId)
    expect(String(cause)).toContain(agentId)
    expect((await db.execute(sql`select avatar_blob, avatar_content_type from users where id = ${userId}`)).rows)
      .toEqual([{ avatar_blob: 'keep-image', avatar_content_type: null }])
    expect((await db.execute(sql`select avatar_blob, avatar_content_type from agents where id = ${agentId}`)).rows)
      .toEqual([{ avatar_blob: null, avatar_content_type: 'image/png' }])
    await db.execute(sql`update users set avatar_content_type = 'image/png' where id = ${userId}`)
    await db.execute(sql`update agents set avatar_blob = 'restored-image' where id = ${agentId}`)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select conname from pg_constraint where conname in ('users_avatar_paired', 'agents_avatar_paired') order by conname`)).rows)
      .toEqual([{ conname: 'agents_avatar_paired' }, { conname: 'users_avatar_paired' }])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0049 checks future writes without rewriting approval or staged history on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0049_plan_approval_tuples')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, warnings } = await startServerOn(driver, before, async (db) => {
      await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
      await db.execute(sql`insert into plan_sessions (project_id, title, created_by) select id, 'History', '{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb from projects`)
      await db.execute(sql`insert into plans (session_id, project_id, version, title, status) select id, project_id, 1, 'Legacy approval without attribution', 'approved' from plan_sessions`)
      await db.execute(sql`insert into plan_tasks (plan_id, key, change, position, revision) select id, 'removed', 'removed', 0, '{"title":"Legacy revision"}'::jsonb from plans`)
    })
    const plan = (await db.execute(sql`select id, session_id from plans`)).rows[0]!
    expect(warnings[0]).toContain('Database warning: Historical plan approval/staged task violations')
    expect(warnings[0]).toContain(String(plan.id))
    expect(warnings[0]).toContain(String(plan.session_id))
    expect(warnings[0]).toContain('plan-task removed')
    expect((await db.execute(sql`select status, approved_by, approved_at from plans`)).rows).toEqual([{ status: 'approved', approved_by: null, approved_at: null }])
    expect((await db.execute(sql`select task_id, change, revision from plan_tasks`)).rows).toEqual([{ task_id: null, change: 'removed', revision: { title: 'Legacy revision' } }])
    expect((await db.execute(sql`select conname, convalidated from pg_constraint where conname in ('plans_approval_tuple', 'plan_tasks_revision_change') order by conname`)).rows).toEqual([
      { conname: 'plan_tasks_revision_change', convalidated: false },
      { conname: 'plans_approval_tuple', convalidated: false }
    ])
    await expect(db.execute(sql`update plans set title = 'Updated'`)).rejects.toThrow()
    await expect(db.execute(sql`update plan_tasks set position = 1`)).rejects.toThrow()
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0050 reports all ownership violations without rewriting rows on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0050_odd_malcolm_colcord')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('A', 'a', 'AA', 'cormacrw/test-app', 'main'), ('B', 'b', 'BB', 'fixture/second-project', 'main')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, name, 'task', '{"kind":"system","component":"server"}'::jsonb from projects`)
    await db.execute(sql`insert into agents (name, role) values ('Dev', 'developer')`)
    await db.execute(sql`insert into runs (project_id, task_id, agent_id, role) select a.id, t.id, ag.id, 'developer' from projects a, tasks t, agents ag where a.slug = 'a' and t.title = 'B'`)
    await db.execute(sql`insert into plan_sessions (project_id, title, created_by) select id, 'Session', '{"kind":"system","component":"server"}'::jsonb from projects where slug = 'b'`)
    await db.execute(sql`insert into plans (project_id, session_id, version, title) select p.id, s.id, 1, 'Plan' from projects p, plan_sessions s where p.slug = 'a'`)
    await db.execute(sql`insert into acceptance_criteria (task_id, position, text) select id, 0, 'Criterion' from tasks where title = 'B'`)
    await db.execute(sql`insert into evidence (task_id, criterion_id, run_id, round, kind, note, size) select t.id, c.id, r.id, 0, 'note', 'Proof', 0 from tasks t, acceptance_criteria c, runs r where t.title = 'A'`)
    await db.execute(sql`insert into evidence (criterion_id, run_id, round, kind, note, size) select c.id, r.id, 0, 'note', 'Null owner', 0 from acceptance_criteria c, runs r`)
    const snapshot = async () => (await db.execute(sql`select jsonb_build_object('runs', (select jsonb_agg(to_jsonb(r) - 'retry_context' - 'fix_kind' - 'operation_id' - 'behaviour_changed' - 're_reviewed' - 'cache_write_tokens' - 'session_start' - 'pm_job' order by r.id) from runs r), 'plans', (select jsonb_agg(p order by p.id) from plans p), 'evidence', (select jsonb_agg(e order by e.id) from evidence e)) as records`)).rows
    const old = await snapshot()
    const error = await migrate(beforeOneTable).then(() => null, (e: unknown) => e)
    expect(error).not.toBeNull()
    const cause = (error as { cause?: Error }).cause ?? error
    expect(String(cause)).toContain('Ownership violations must be fixed by hand')
    for (const table of ['runs', 'plans', 'evidence']) {
      const rows = (await db.execute(sql.raw('select id from ' + table))).rows
      for (const row of rows) expect(String(cause)).toContain(String(row.id))
    }
    expect(await snapshot()).toEqual(old)
    expect((await db.execute(sql`select conname from pg_constraint where conname = 'runs_task_same_project_fk'`)).rows).toEqual([])
    // A human can repair the edges and retry without losing historical records.
    await db.execute(sql`update runs set project_id = (select project_id from tasks where tasks.id = runs.task_id)`)
    await db.execute(sql`update plans set project_id = (select project_id from plan_sessions where plan_sessions.id = plans.session_id)`)
    await db.execute(sql`update evidence set criterion_id = null`)
    const repaired = await snapshot()
    await migrate(beforeOneTable)
    expect(await snapshot()).toEqual(repaired)
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0051 preserves existing task PRs, approvals, evidence and direct epics on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0051_premium_chameleon')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into epics (project_id, title, review_mode, created_by) select id, 'Existing direct epic', 'direct', ${actor} from projects`)
    await db.execute(sql`insert into tasks (project_id, epic_id, number, title, type, status, branch, pr_number, pr_url, head_sha, approved_head_sha, created_by)
      select project_id, id, 1, 'Existing open PR', 'task', 'human_review', 'corral/existing', 42, 'https://github.com/cormacrw/test-app/pull/42', 'approved-head', 'approved-head', ${actor} from epics`)
    await db.execute(sql`insert into agents (name, role) values ('Vera', 'reviewer')`)
    await db.execute(sql`insert into runs (project_id, task_id, agent_id, role, state, outcome, ended_at)
      select t.project_id, t.id, a.id, 'reviewer', 'completed', 'approved', now() from tasks t, agents a`)
    await db.execute(sql`insert into acceptance_criteria (task_id, position, text) select id, 0, 'Preserve the result' from tasks`)
    await db.execute(sql`insert into evidence (task_id, run_id, criterion_id, round, kind, note, blob, file_name, content_type, size)
      select t.id, r.id, c.id, 0, 'screenshot', 'Original evidence', 'blob-hash', 'original.png', 'image/png', 42 from tasks t, runs r, acceptance_criteria c`)
    await db.execute(sql`insert into reviews (task_id, run_id, round, head_sha, verdict, summary, criteria, author)
      select t.id, r.id, 0, 'approved-head', 'approved', 'Original approval', jsonb_build_array(jsonb_build_object('criterionId', c.id, 'met', true, 'note', 'Verified')), ${actor} from tasks t, runs r, acceptance_criteria c`)
    const snapshot = async () => ({
      tasks: (await db.execute(sql`select id, branch, pr_number, pr_url, head_sha, approved_head_sha, status from tasks`)).rows,
      epics: (await db.execute(sql`select * from epics`)).rows,
      reviews: (await db.execute(sql`select * from reviews`)).rows,
      evidence: (await db.execute(sql`select * from evidence`)).rows
    })
    const original = await snapshot()
    await migrate(beforeOneTable)
    // Later migrations dropped these columns, unused by then
    const kept = (epic: Record<string, unknown>) => Object.fromEntries(Object.entries(epic).filter(([column]) => column !== 'rebase_requested' && column !== 'conflict_files'))
    expect(await snapshot()).toEqual({ ...original, epics: original.epics.map(epic => ({ ...kept(epic), approved_head_sha: null, approved_base_sha: null, sync_error: null, sync_retried_at: null, task_id: null, merged_at: null })) })
    expect((await db.execute(sql`select integration_protocol from tasks`)).rows).toEqual([{ integration_protocol: 0 }])
    expect((await db.execute(sql`select * from task_submissions`)).rows).toEqual([])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0057 creates the complete performance table after main 0056 on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0057_easy_iron_monger')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    const journal = JSON.parse(await readFile(join(beforeOneTable, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string, when: number }[] }
    const index = journal.entries.findIndex(entry => entry.tag === '0057_easy_iron_monger')
    const previous = journal.entries[index - 1]!.when
    const added = journal.entries[index]!.when
    expect(added).toBeGreaterThan(previous)
    expect(Number((await db.execute(sql`select max(created_at) as latest from drizzle.__drizzle_migrations`)).rows[0]!.latest)).toBe(previous)
    expect((await db.execute(sql`select table_name from information_schema.tables where table_name = 'perf_samples'`)).rows).toEqual([])
    await migrate(beforeOneTable)
    await db.execute(sql`insert into perf_samples (kind, name, duration_ms, metric, session_id, query_count, db_time_ms)
      values ('page', '/tasks/[ref]', 120, 'navigation', '00000000-0000-4000-8000-000000000001', 3, 12.5)`)
    expect((await db.execute(sql`select metric, session_id, query_count, db_time_ms from perf_samples`)).rows)
      .toEqual([{ metric: 'navigation', session_id: '00000000-0000-4000-8000-000000000001', query_count: 3, db_time_ms: 12.5 }])
    expect(Number((await db.execute(sql`select max(created_at) as latest from drizzle.__drizzle_migrations`)).rows[0]!.latest)).toBe(journal.entries.at(-1)!.when)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select count(*)::int as count from perf_samples`)).rows).toEqual([{ count: 1 }])
  })
})
