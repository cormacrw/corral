import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openDatabase, type DatabaseLocation } from './client.ts'
import { SEARCH_PATH } from './schema/schemas.ts'

// Raw connections see every app's schema, as the apps' own do (D35)
const SET_PATH = `SET search_path TO ${SEARCH_PATH}`
import { requireDatabase } from './testing.ts'

const migrationsFolder = join(import.meta.dirname, '..', 'migrations')
// The migration that folds the old delivery table into tasks (D31). Tests of
// earlier migrations read the old tables afterwards, so they stop before it.
const ONE_TASKS_TABLE_MIGRATION = '0075_one_tasks_table'

// Both drivers return `rows` from execute; only this type says so
type RowsDatabase = ReturnType<typeof drizzle>

interface Journal { entries: { idx: number, tag: string }[] }

// A copy of the migrations folder that stops before `tag`, so a test can
// put rows in the old shape before the migration under test runs
async function migrationsBefore(tag: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'corral-migrations-'))
  await cp(migrationsFolder, dir, { recursive: true })
  const journalPath = join(dir, 'meta', '_journal.json')
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as Journal
  const stop = journal.entries.findIndex(e => e.tag === tag)
  expect(stop, `migration ${tag} exists`).toBeGreaterThan(0)
  journal.entries = journal.entries.slice(0, stop)
  await writeFile(journalPath, JSON.stringify(journal))
  return dir
}

// A run row without the pm_job column 0071 dropped
function withoutPmJob(run: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(run).filter(([column]) => column !== 'pm_job'))
}

// The migration that adds tasks.kind and epic_review_rounds
const TASK_KIND_MIGRATION = '0062_gorgeous_expediter'
// The migration that adds parent tasks
const PARENT_MIGRATION = '0063_fresh_red_wolf'
// The first of the two that recreate run_state and epic_review_state
const STATE_TYPES_MIGRATION = '0067_nice_chronomancer'

// Every migration before ONE_TASKS_TABLE_MIGRATION, for the tests of earlier ones
let beforeOneTable: string
beforeAll(async () => {
  beforeOneTable = await migrationsBefore(ONE_TASKS_TABLE_MIGRATION)
})
afterAll(() => rm(beforeOneTable, { recursive: true, force: true }))

describe('migrations', () => {
  const cleanup: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    for (const fn of cleanup.splice(0)) await fn()
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('gives epics of two or more tasks a parent, and reports its counts on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore(PARENT_MIGRATION)
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const human = '{"kind":"human","userId":"u"}'
    // Read after every later migration too, so in the shape both share
    const untouched = sql`select number, status::text, branch, pr_number, updated_at from tasks where status::text <> 'parent' order by number`
    let tasksBefore: unknown[] = []
    const { db, warnings } = await startServerOn(driver, before, async (seeded) => {
      await seeded.execute(sql`insert into projects (name, slug, prefix, repository, default_branch, next_task_number) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main', 9)`)
      await seeded.execute(sql.raw(`insert into epics (project_id, title, description, priority, created_by, created_at, review_state, branch, pr_number, merge_commit_sha)
      select p.id, t, d, pr::task_priority, '${human}', c::timestamptz, rs::epic_review_state, b, n, m from projects p, (values
        ('Two', E'First line\n\n- second', 'urgent', '2026-01-02T00:00:00Z', null, 'corral/two', 7, null),
        ('Merged', E'\\n\\n', 'low', '2026-01-01T00:00:00Z', 'merged', 'corral/merged', 8, 'abc'),
        ('One', '', 'medium', '2026-01-03T00:00:00Z', null, null, null, null),
        ('Deleted down to one', '', 'medium', '2026-01-04T00:00:00Z', null, null, null, null),
        ('Empty', '', 'medium', '2026-01-05T00:00:00Z', null, null, null, null),
        ('All deleted', '', 'medium', '2026-01-06T00:00:00Z', null, null, null, null)
      ) as v(t, d, pr, c, rs, b, n, m)`))
      await seeded.execute(sql.raw(`insert into tasks (project_id, number, title, type, status, created_by, epic_id, deleted_at, pr_number, pr_url, integration_protocol)
      select p.id, n, t, 'task', s::task_status, '${human}', e.id, x::timestamptz, pn, pu, ip from projects p, (values
        (1, 'Active', 'in_progress', 'Two', null, 11, 'https://pr/11', 0),
        (2, 'Merged', 'merged', 'Two', null, null, null, 0),
        (3, 'Done a', 'merged', 'Merged', null, null, null, 0),
        (4, 'Done b', 'merged', 'Merged', null, null, null, 0),
        (5, 'Only', 'ready', 'One', null, null, null, 1),
        (6, 'Kept', 'ready', 'Deleted down to one', null, null, null, 0),
        (7, 'Gone', 'ready', 'Deleted down to one', '2026-02-01T00:00:00Z', null, null, 0),
        (8, 'Gone too', 'ready', 'All deleted', '2026-02-01T00:00:00Z', null, null, 0)
      ) as v(n, t, s, et, x, pn, pu, ip) join epics e on e.title = v.et`))
      await seeded.execute(sql.raw(`insert into audit_log (project_id, actor, action, detail, created_at)
      select project_id, '${human}', 'epic.pr', jsonb_build_object('epicId', id, 'event', 'merged'), '2026-03-01T00:00:00Z' from epics where title = 'Merged'`))
      tasksBefore = (await seeded.execute(untouched)).rows
    })
    expect((await db.execute(untouched)).rows).toEqual(tasksBefore)
    // Since 0075 the parent's row carries its delivery
    const parents = (await db.execute(sql`select t.number, t.title, t.description, t.status, t.priority, t.type, t.parent_id, t.created_at, t.delivery_merged_at as merged_at
      from tasks t where t.status::text = 'parent' and t.number is not null order by t.number`)).rows as Record<string, unknown>[]
    expect(parents.map(p => [p.number, p.title, p.status, p.priority, p.type, p.parent_id])).toEqual([
      [9, 'Merged', 'parent', 'low', 'task', null],
      [10, 'Two', 'parent', 'urgent', 'task', null]
    ])
    expect(parents[0]!.description).toBeNull()
    expect(parents[1]!.description).toEqual({ type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'First line' }] },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: '- second' }] }
    ] })
    expect(new Date(parents[1]!.created_at as string).toISOString()).toBe('2026-01-02T00:00:00.000Z')
    expect(new Date(parents[0]!.merged_at as string).toISOString()).toBe('2026-03-01T00:00:00.000Z')
    expect(parents[1]!.merged_at).toBeNull()
    expect((await db.execute(sql`select next_task_number from projects`)).rows).toEqual([{ next_task_number: 11 }])
    expect((await db.execute(sql`select count(*)::int as n from audit_log where action = 'task.created'`)).rows).toEqual([{ n: 2 }])
    expect(warnings).toEqual(['Database warning: Parent tasks: 2 created, 2 one-task epics collapsed, 2 empty epics skipped'])
    // A parent can't take on work of its own
    await expect(db.execute(sql`update tasks set parent_id = (select id from tasks where number = 9) where number = 10`)).rejects.toThrow()
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('classifies existing tasks by kind on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore(TASK_KIND_MIGRATION)
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into epics (project_id, title, created_by) select id, 'Epic', '{"kind":"human","userId":"u"}' from projects`)
    await db.execute(sql`update epics set branch = 'corral/epic-a'`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by, epic_id, branch)
      select p.id, n, t, 'task', '{"kind":"human","userId":"u"}', case when e then ep.id end, b
      from projects p, epics ep, (values
        (1, 'Existing task', true, null),
        (2, 'Rebase epic: Search', true, 'corral/epic-a'),
        (7, 'Rebase epic: my own title', true, 'somewhere-else'),
        (3, 'Resolve the conflict', true, 'corral/epic-rebase/abc'),
        (4, 'Fix integration: rename', true, null),
        (5, 'CI failed: lint', true, null),
        (6, 'Fix integration: not in an epic', false, null)
      ) as v(n, t, e, b)`)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select number, kind from tasks where status::text <> 'parent' order by number`)).rows).toEqual([
      { number: 1, kind: 'normal' }, { number: 2, kind: 'conflict' }, { number: 3, kind: 'conflict' },
      { number: 4, kind: 'fix' }, { number: 5, kind: 'fix' }, { number: 6, kind: 'normal' }, { number: 7, kind: 'normal' }
    ])
    await expect(db.execute(sql`update tasks set kind = 'unknown'`)).rejects.toThrow()
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('recreates the run and review state types, keeping rows and the rules on run state, on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore(STATE_TYPES_MIGRATION)
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db } = await startServerOn(driver, before, async (seeded) => {
      await seeded.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
      await seeded.execute(sql`insert into epics (project_id, title, review_state, created_by) select id, 'Approved', 'ready_to_merge', '{"kind":"system","component":"server"}'::jsonb from projects`)
      // Integration reviews: live PM runs would have ended in 0071
      await seeded.execute(sql`insert into agents (name, role) values ('Vera', 'reviewer')`)
      await seeded.execute(sql`insert into runs (project_id, agent_id, epic_id, role, state, ended_at)
        select p.id, a.id, e.id, 'reviewer', s.state::run_state, case when s.state = 'completed' then now() end
        from projects p, agents a, epics e, (values ('queued'), ('running'), ('completed')) s(state)`)
    })
    expect((await db.execute(sql`select delivery_review_state::text as review_state from tasks where status::text = 'parent'`)).rows).toEqual([{ review_state: 'ready_to_merge' }])
    expect((await db.execute(sql`select state::text from runs order by number`)).rows).toEqual([{ state: 'queued' }, { state: 'running' }, { state: 'completed' }])
    await expect(db.execute(sql`update tasks set delivery_review_state = 'conflict' where status::text = 'parent'`)).rejects.toThrow()
    await expect(db.execute(sql`update runs set state = 'stopping' where state = 'running'`)).rejects.toThrow()
    // A finished run still needs its end time, and only a finished run has one
    await expect(db.execute(sql`update runs set state = 'completed' where state = 'running'`)).rejects.toThrow()
    await expect(db.execute(sql`update runs set ended_at = now() where state = 'queued'`)).rejects.toThrow()
    expect((await db.execute(sql`select column_name from information_schema.columns where table_name = 'tasks' and column_name in ('conflict_files', 'rebase_requested')`)).rows).toEqual([])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0044 diagnoses historical messages while preserving reads on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0044_blushing_roughhouse')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const legacy = { rows: [] as Record<string, unknown>[] }
    const { db, warnings } = await startServerOn(driver, before, async (db) => {
      await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
      await db.execute(sql`insert into plan_sessions (project_id, title, created_by) select id, 'History', '{"kind":"system","component":"server"}'::jsonb from projects`)
      await db.execute(sql`insert into plan_messages (session_id, role, kind, text, recommendation)
        select id, 'human', 'question', 'Legacy human question', null from plan_sessions
        union all select id, 'pm', 'legacy-kind', 'Legacy PM kind', null from plan_sessions
        union all select id, 'pm', 'message', 'Legacy recommendation', 'Keep this' from plan_sessions`)
      legacy.rows = (await db.execute(sql`select * from plan_messages order by id`)).rows
    })
    // 0071 renamed the table, keeping its rows and its constraints NOT VALID
    expect((await db.execute(sql`select * from messages order by id`)).rows).toEqual(legacy.rows.map(row => expect.objectContaining(row)))
    // One warning: routine notices stay out of the server's output
    expect(warnings[0]).toContain('Database warning: Historical plan message violations')
    for (const row of legacy.rows) {
      expect(warnings[0]).toContain(String(row.id))
      expect(warnings[0]).toContain(String(row.session_id))
    }
    expect((await db.execute(sql`select convalidated from pg_constraint where conname in ('messages_role_kind', 'messages_question_fields')`)).rows)
      .toEqual([{ convalidated: false }, { convalidated: false }])
    await expect(db.execute(sql`update messages set text = 'Changed'`)).rejects.toThrow()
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

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0035 adds designer without changing existing agents or runs on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0035_amused_bloodaxe')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into agents (name, role) values ('Juno', 'pm'), ('Atlas', 'developer'), ('Vera', 'reviewer')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, 'Existing task', 'task', '{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb from projects`)
    await db.execute(sql`insert into runs (project_id, agent_id, task_id, role, state, ended_at) select p.id, a.id, t.id, a.role, 'completed', now() from projects p, agents a, tasks t where a.role <> 'pm'`)
    const agents = (await db.execute(sql`select * from agents order by name`)).rows
    const runs = (await db.execute(sql`select * from runs order by id`)).rows
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select * from agents order by name`)).rows).toEqual(agents)
    expect((await db.execute(sql`select * from runs order by id`)).rows).toEqual(runs.map(run => ({ ...withoutPmJob(run), timings: null, review: null, conflicted_files: null, retry_context: null, cache_write_tokens: null, session_start: null, fix_kind: null, operation_id: null, behaviour_changed: null, re_reviewed: null })))
    await db.execute(sql`insert into agents (name, role) values ('Iris', 'designer')`)
    expect((await db.execute(sql`select role from agents where name = 'Iris'`)).rows).toEqual([{ role: 'designer' }])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('upgrades historical runs and tasks after 0030 without data loss, on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0031_omniscient_firedrake')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    const journal = JSON.parse(await readFile(join(beforeOneTable, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string, when: number }[] }
    const main = journal.entries.find(e => e.tag === '0030_lumpy_wiccan')!
    const added = journal.entries.find(e => e.tag === '0031_omniscient_firedrake')!
    expect(added.when).toBeGreaterThan(main.when)
    expect(Number((await db.execute(sql`select max(created_at) as latest from drizzle.__drizzle_migrations`)).rows[0]!.latest)).toBe(main.when)
    expect((await db.execute(sql`select column_name from information_schema.columns where table_name = 'runs' and column_name = 'runner_name'`)).rows).toEqual([])
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into agents (name, role) values ('Developer', 'developer')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, 'Historical task', 'task', '{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb from projects`)
    await db.execute(sql`insert into runs (project_id, agent_id, task_id, role, state, ended_at)
      select p.id, a.id, t.id, 'developer', 'completed', now() from projects p, agents a, tasks t`)

    await migrate(beforeOneTable)
    expect((await db.execute(sql`select data_type, is_nullable from information_schema.columns where table_name = 'runs' and column_name = 'runner_name'`)).rows).toEqual([{ data_type: 'text', is_nullable: 'YES' }])
    expect((await db.execute(sql`select state, runner_name from runs`)).rows).toEqual([{ state: 'completed', runner_name: null }])
    await db.execute(sql`update runs set runner_name = 'home-server'`)
    expect((await db.execute(sql`select runner_name from runs`)).rows).toEqual([{ runner_name: 'home-server' }])
    expect((await db.execute(sql`select rebase_only, approved_head_sha from tasks`)).rows).toEqual([{ rebase_only: false, approved_head_sha: null }])
    await db.execute(sql`update tasks set rebase_only = true, approved_head_sha = 'approved-head'`)
    await db.execute(sql`update runs set outcome = 'pr_rebased'`)
    expect((await db.execute(sql`select outcome from runs`)).rows).toEqual([{ outcome: 'pr_rebased' }])
    expect((await db.execute(sql`select rebase_only, approved_head_sha from tasks`)).rows).toEqual([{ rebase_only: true, approved_head_sha: 'approved-head' }])
    expect(Number((await db.execute(sql`select max(created_at) as latest from drizzle.__drizzle_migrations`)).rows[0]!.latest)).toBe(journal.entries.at(-1)!.when)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select runner_name from runs`)).rows).toEqual([{ runner_name: 'home-server' }])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0034 adds dismissal without changing historical deployment notes or read state on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0034_typical_prowler')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into deployments (project_id, to_sha, notes, notes_status, read_at)
      select id, 'abc1234', 'Existing release notes', 'ready', '2026-10-01T12:00:00Z' from projects`)
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select notes, notes_status, read_at is not null as read, dismissed_at from deployments`)).rows)
      .toEqual([{ notes: 'Existing release notes', notes_status: 'ready', read: true, dismissed_at: null }])
    await migrate(beforeOneTable)
    expect((await db.execute(sql`select count(*)::int as count from deployments`)).rows).toEqual([{ count: 1 }])
  })

  describe('0045 project-scoped edges', () => {
    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    // Two projects, each with two epics and two tasks, in the old shape
    async function seed(driver: 'pglite' | 'postgres') {
      const before = await migrationsBefore('0045_robust_jackpot')
      cleanup.push(() => rm(before, { recursive: true, force: true }))
      const { db, migrate } = await open(driver)
      await migrate(before)
      for (const prefix of ['AA', 'BB']) {
        await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values (${prefix}, ${prefix}, ${prefix}, ${`o/${prefix}`}, 'main')`)
        for (const n of [1, 2]) {
          await db.execute(sql`insert into epics (project_id, title, created_by) select id, ${`${prefix}${n}`}, ${actor} from projects where prefix = ${prefix}`)
          await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, ${n}, 'T', 'task', ${actor} from projects where prefix = ${prefix}`)
        }
      }
      const task = (prefix: string, n: number) => sql`(select t.id from tasks t join projects p on p.id = t.project_id where p.prefix = ${prefix} and t.number = ${n})`
      const epic = (title: string) => sql`(select id from epics where title = ${title})`
      return { db, migrate, task, epic }
    }

    it.for([
      { driver: 'pglite' as const },
      { driver: 'postgres' as const }
    ])('fills in the project of every same-project row on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
      requireDatabase(driver, context)
      const { db, migrate, task, epic } = await seed(driver)
      await db.execute(sql`update tasks set epic_id = ${epic('AA1')} where id = ${task('AA', 1)}`)
      await db.execute(sql`insert into task_dependencies (task_id, depends_on_id) values (${task('AA', 1)}, ${task('AA', 2)})`)
      await db.execute(sql`insert into epic_dependencies (epic_id, depends_on_epic_id) values (${epic('BB1')}, ${epic('BB2')})`)

      await migrate(beforeOneTable)

      const prefixes = (table: string) => db.execute(sql`select p.prefix from ${sql.raw(table)} d join projects p on p.id = d.project_id`)
      expect((await prefixes('task_dependencies')).rows).toEqual([{ prefix: 'AA' }])
      expect((await prefixes('epic_dependencies')).rows).toEqual([{ prefix: 'BB' }])
      expect((await db.execute(sql`select count(*)::int as count from tasks where epic_id is not null`)).rows).toEqual([{ count: 1 }])
      await db.execute(sql`delete from epics where title = 'AA1'`)
      expect((await db.execute(sql`select count(*)::int as count from tasks where epic_id is null`)).rows).toEqual([{ count: 4 }])
    })

    it.for([
      { driver: 'pglite' as const },
      { driver: 'postgres' as const }
    ])('reports every cross-project row and stops without changing anything on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
      requireDatabase(driver, context)
      const { db, migrate, task, epic } = await seed(driver)
      await db.execute(sql`update tasks set epic_id = ${epic('BB1')} where id = ${task('AA', 1)}`)
      await db.execute(sql`insert into task_dependencies (task_id, depends_on_id) values (${task('AA', 2)}, ${task('BB', 2)})`)
      await db.execute(sql`insert into epic_dependencies (epic_id, depends_on_epic_id) values (${epic('AA2')}, ${epic('BB2')})`)
      await db.execute(sql`insert into epic_dependencies (epic_id, depends_on_epic_id) values (${epic('AA1')}, ${epic('AA2')})`)

      const error = await migrate(beforeOneTable).then(() => null, (e: unknown) => e as Error & { cause?: Error })
      const message = error?.cause?.message ?? error?.message
      expect(message).toContain('Cross-project rows must be fixed by hand')
      expect(message).toMatch(/task AA-1 \(.+\) is in epic .+ \(BB1, BB\)/)
      expect(message).toMatch(/task AA-2 \(.+\) depends on task BB-2/)
      expect(message).toMatch(/epic .+ \(AA2, AA\) depends on epic .+ \(BB2, BB\)/)
      expect(message).not.toContain('(AA1, AA) depends on')

      // Nothing was rewritten, and the migration didn't count as applied
      expect((await db.execute(sql`select count(*)::int as count from tasks where epic_id is not null`)).rows).toEqual([{ count: 1 }])
      expect((await db.execute(sql`select count(*)::int as count from task_dependencies`)).rows).toEqual([{ count: 1 }])
      expect((await db.execute(sql`select count(*)::int as count from epic_dependencies`)).rows).toEqual([{ count: 2 }])
      expect((await db.execute(sql`select column_name from information_schema.columns where table_name = 'task_dependencies' and column_name = 'project_id'`)).rows).toEqual([])

      // Once a human has fixed the rows, the same migration goes through
      await db.execute(sql`update tasks set epic_id = null`)
      await db.execute(sql`delete from task_dependencies`)
      await db.execute(sql`delete from epic_dependencies where depends_on_epic_id = ${epic('BB2')}`)
      await migrate(beforeOneTable)
      expect((await db.execute(sql`select count(*)::int as count from epic_dependencies where project_id is not null`)).rows).toEqual([{ count: 1 }])
    })
  })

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

  it('0028 preserves historical runs with null runner ownership', { timeout: 60_000 }, async () => {
    const before = await migrationsBefore('0028_complex_clint_barton')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const client = new PGlite()
    await client.exec(SET_PATH)
    cleanup.push(() => client.close())
    const db = drizzle(client, { casing: 'snake_case' })
    await migrate(db, { migrationsFolder: before })
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
    await db.execute(sql`insert into agents (name, role) values ('Developer', 'developer')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, 'Historical task', 'task', '{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb from projects`)
    await db.execute(sql`insert into runs (project_id, agent_id, task_id, role, state, ended_at)
      select p.id, a.id, t.id, 'developer', 'completed', now() from projects p, agents a, tasks t`)
    await migrate(db, { migrationsFolder: beforeOneTable })
    expect((await db.execute(sql`select state, runner_id from runs`)).rows).toEqual([{ state: 'completed', runner_id: null }])
    await db.execute(sql`insert into runs (project_id, agent_id, task_id, role, runner_id)
      select p.id, a.id, t.id, 'developer', 'runner-B' from projects p, agents a, tasks t`)
    expect((await db.execute(sql`select runner_id from runs order by number`)).rows).toEqual([{ runner_id: null }, { runner_id: 'runner-B' }])
  })

  it('0015 turns every task of the four old types into a task (D19)', { timeout: 60_000 }, async () => {
    const before = await migrationsBefore('0015_task_bug_spike')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const client = new PGlite()
    await client.exec(SET_PATH)
    cleanup.push(() => client.close())
    const db = drizzle(client, { casing: 'snake_case' })
    await migrate(db, { migrationsFolder: before })

    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
    const oldTypes = ['frontend', 'backend', 'full_stack', 'infrastructure']
    for (const [i, type] of oldTypes.entries()) {
      await db.execute(sql`insert into tasks (project_id, number, title, type, created_by)
        select id, ${i + 1}, ${`Task ${i + 1}`}, ${type}::task_type, ${actor} from projects`)
    }
    // A revision staged on a plan carries a type too
    await db.execute(sql`insert into plan_sessions (project_id, title, created_by) select id, 'S', ${actor} from projects`)
    await db.execute(sql`insert into plans (session_id, project_id, version, title) select s.id, s.project_id, 1, 'Plan' from plan_sessions s`)
    await db.execute(sql`insert into plan_tasks (plan_id, task_id, key, change, position, revision)
      select p.id, t.id, 't1', 'changed', 0, '{"title":"T","description":"","type":"frontend","priority":"medium","humanReview":false,"acceptanceCriteria":[],"epicId":null,"dependsOn":[]}'::jsonb
      from plans p, tasks t where t.number = 1`)

    // Up to 0015 only, so later changes to the enum don't show
    const through = await migrationsBefore('0016_design_tasks')
    cleanup.push(() => rm(through, { recursive: true, force: true }))
    await migrate(db, { migrationsFolder: through })

    const tasks = await db.execute(sql`select number, type::text as type from tasks order by number`)
    expect(tasks.rows).toEqual(oldTypes.map((_, i) => ({ number: i + 1, type: 'task' })))
    const revision = await db.execute(sql`select revision->>'type' as type from plan_tasks`)
    expect(revision.rows).toEqual([{ type: 'task' }])
    const values = await db.execute(sql`select unnest(enum_range(null::task_type))::text as value`)
    expect(values.rows.map(r => r.value)).toEqual(['task', 'bug', 'spike'])
    // Two full migration runs on PGlite
  })
  it('0016 adds the design type and design versions to a database with tasks (D20)', { timeout: 60_000 }, async () => {
    const before = await migrationsBefore('0016_design_tasks')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const client = new PGlite()
    await client.exec(SET_PATH)
    cleanup.push(() => client.close())
    const db = drizzle(client, { casing: 'snake_case' })
    await migrate(db, { migrationsFolder: before })

    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
    for (const [i, type] of ['task', 'bug', 'spike'].entries()) {
      await db.execute(sql`insert into tasks (project_id, number, title, type, human_review, created_by)
        select id, ${i + 1}, ${`Task ${i + 1}`}, ${type}::task_type, ${i === 1}, ${actor} from projects`)
    }

    await migrate(db, { migrationsFolder: beforeOneTable })

    // Existing tasks are untouched
    const existing = await db.execute(sql`select number, type::text as type, human_review from tasks order by number`)
    expect(existing.rows).toEqual([
      { number: 1, type: 'task', human_review: false },
      { number: 2, type: 'bug', human_review: true },
      { number: 3, type: 'spike', human_review: false }
    ])
    const values = await db.execute(sql`select unnest(enum_range(null::task_type))::text as value`)
    expect(values.rows.map(r => r.value)).toEqual(['task', 'bug', 'spike', 'design'])

    // A design task with versions numbered per task
    await db.execute(sql`insert into tasks (project_id, number, title, type, human_review, created_by)
      select id, 4, 'Login design', 'design', true, ${actor} from projects`)
    const version = (n: number) => sql`insert into design_versions (task_id, version, bundle_blob, spec_blob, screenshots, branch, commit_sha)
      select id, ${n}, 'bundle', 'spec', '[{"blob":"shot","fileName":"login.png","contentType":"image/png"}]'::jsonb, 'design/PA-4', 'abc123' from tasks where number = 4`
    await db.execute(version(1))
    await db.execute(version(2))
    const versions = await db.execute(sql`select version, status::text as status, feedback from design_versions order by version`)
    expect(versions.rows).toEqual([{ version: 1, status: 'submitted', feedback: null }, { version: 2, status: 'submitted', feedback: null }])
    await expect(db.execute(version(2))).rejects.toThrow()
    await expect(db.execute(sql`update design_versions set version = 0 where version = 1`)).rejects.toThrow()
    // Versions go with their task
    await db.execute(sql`delete from tasks where number = 4`)
    expect((await db.execute(sql`select * from design_versions`)).rows).toEqual([])
  })

  it('0023 adds closed_at to plan sessions, leaving existing sessions open', { timeout: 60_000 }, async () => {
    const before = await migrationsBefore('0023_third_mandrill')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const client = new PGlite()
    await client.exec(SET_PATH)
    cleanup.push(() => client.close())
    const db = drizzle(client, { casing: 'snake_case' })
    await migrate(db, { migrationsFolder: before })

    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
    await db.execute(sql`insert into plan_sessions (project_id, title, unread, created_by) select id, 'S', true, ${actor} from projects`)

    await migrate(db, { migrationsFolder: beforeOneTable })

    // Reins' conversations since 0071
    const sessions = await db.execute(sql`select title, unread, closed_at from conversations`)
    expect(sessions.rows).toEqual([{ title: 'S', unread: true, closed_at: null }])
  })

  // On both drivers: Postgres can't use an enum value in the transaction
  // that adds it, so the check compares the kind as text
  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0024 makes evidence files optional for notes, keeping existing evidence, on $driver (D21)', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0024_evidence_note')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)

    await migrate(before)
    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
    await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, 'T', 'task', ${actor} from projects`)
    await db.execute(sql`insert into agents (role, name) values ('developer', 'Dev')`)
    await db.execute(sql`insert into runs (task_id, project_id, agent_id, role) select t.id, t.project_id, a.id, 'developer' from tasks t, agents a`)
    await db.execute(sql`insert into evidence (task_id, run_id, round, kind, note, blob, file_name, content_type, size)
      select t.id, r.id, 0, 'screenshot', 'Login page', 'abc123', 'login.png', 'image/png', 42 from tasks t, runs r`)

    await migrate(beforeOneTable)

    // Existing evidence keeps its file
    const existing = await db.execute(sql`select kind::text as kind, note, blob, file_name, content_type, size from evidence`)
    expect(existing.rows).toEqual([{ kind: 'screenshot', note: 'Login page', blob: 'abc123', file_name: 'login.png', content_type: 'image/png', size: 42 }])
    const insert = (kind: string) => db.execute(sql`insert into evidence (task_id, run_id, round, kind, note, size)
      select t.id, r.id, 0, ${kind}::evidence_kind, 'No visible change', 0 from tasks t, runs r`)
    // A note needs no file; any other kind still does
    await insert('note')
    await expect(insert('screenshot')).rejects.toThrow()
    const notes = await db.execute(sql`select note, blob, file_name, content_type from evidence where kind = 'note'`)
    expect(notes.rows).toEqual([{ note: 'No visible change', blob: null, file_name: null, content_type: null }])
  })

  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0027 makes epics already on the board direct and new ones take the project default, on $driver (D27)', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0027_epic_review_modes')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)

    await migrate(before)
    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
    // In progress, all merged, only Backlog, and only a deleted board task
    const epics = { inProgress: 'in_progress', merged: 'merged', backlog: 'backlog', deleted: 'ready' }
    for (const [i, [title, status]] of Object.entries(epics).entries()) {
      await db.execute(sql`insert into epics (project_id, title, created_by) select id, ${title}, ${actor} from projects`)
      await db.execute(sql`insert into tasks (project_id, number, epic_id, title, type, status, deleted_at, created_by)
        select e.project_id, ${i + 1}, e.id, 'T', 'task', ${status}::task_status, ${title === 'deleted' ? sql`now()` : null}, ${actor} from epics e where e.title = ${title}`)
    }
    await db.execute(sql`insert into tasks (project_id, number, epic_id, title, type, status, created_by)
      select e.project_id, 5, e.id, 'T', 'task', 'merged', ${actor} from epics e where e.title = 'inProgress'`)

    await migrate(beforeOneTable)

    const modes = await db.execute(sql`select title, review_mode::text as mode, branch, pr_number, pr_head_sha, review_state from epics order by title`)
    expect(modes.rows).toEqual([
      { title: 'backlog', mode: 'epic', branch: null, pr_number: null, pr_head_sha: null, review_state: null },
      { title: 'deleted', mode: 'epic', branch: null, pr_number: null, pr_head_sha: null, review_state: null },
      { title: 'inProgress', mode: 'direct', branch: null, pr_number: null, pr_head_sha: null, review_state: null },
      { title: 'merged', mode: 'direct', branch: null, pr_number: null, pr_head_sha: null, review_state: null }
    ])
    const projects = await db.execute(sql`select epic_review_mode_default::text as mode from projects`)
    expect(projects.rows).toEqual([{ mode: 'epic' }])
  })

  describe('0038 run lifecycle checks', () => {
    const tag = '0038_loving_daimon_hellstrom'
    async function historical(driver: 'pglite' | 'postgres') {
      const before = await migrationsBefore(tag)
      cleanup.push(() => rm(before, { recursive: true, force: true }))
      const { db, migrate } = await open(driver)
      await migrate(before)
      const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
      await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
      await db.execute(sql`insert into tasks (project_id, number, title, type, created_by) select id, 1, 'T', 'task', ${actor} from projects`)
      await db.execute(sql`insert into agents (name, role) values ('Juno', 'pm'), ('Atlas', 'developer')`)
      return { db, migrate }
    }
    const insertDeveloperRun = (state: string, outcome: string | null, endedAt: boolean) => sql`insert into runs (project_id, agent_id, task_id, role, state, outcome, ended_at)
      select t.project_id, a.id, t.id, 'developer', ${state}::run_state, ${outcome}::run_outcome, ${endedAt ? sql`now()` : null} from tasks t, agents a where a.role = 'developer'`

    it.for([
      { driver: 'pglite' as const },
      { driver: 'postgres' as const }
    ])('lists rows that break the checks and stops, changing nothing, on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
      requireDatabase(driver, context)
      const { db, migrate } = await historical(driver)
      await db.execute(insertDeveloperRun('running', 'approved', true))
      await db.execute(insertDeveloperRun('completed', 'pr_opened', false))
      await db.execute(insertDeveloperRun('completed', 'pr_opened', true))
      const rows = () => db.execute(sql`select number, state::text as state, outcome::text as outcome, ended_at is not null as ended from runs order by number`)
      const stored = (await rows()).rows

      const failure = await migrate(beforeOneTable).then(() => null, (error: Error & { cause?: Error }) => error.cause?.message ?? error.message)
      expect(failure).toContain('4 check violation(s) in runs')
      expect(failure).toMatch(/run #1 \([0-9a-f-]+\): runs_ended_at_matches_state, role=developer state=running outcome=approved/)
      expect(failure).toMatch(/run #1 .*: runs_outcome_only_when_ended/)
      expect(failure).toMatch(/run #1 .*: runs_outcome_matches_role/)
      expect(failure).toMatch(/run #2 .*: runs_ended_at_matches_state, role=developer state=completed outcome=pr_opened/)
      expect(failure).not.toContain('run #3')
      expect((await rows()).rows).toEqual(stored)
      expect((await db.execute(sql`select count(*)::int as n from pg_constraint where conname like 'runs_%' and conname <> 'runs_task_unless_pm' and contype = 'c'`)).rows).toEqual([{ n: 0 }])
    })

    it.for([
      { driver: 'pglite' as const },
      { driver: 'postgres' as const }
    ])('passes outcome-less PM turns and interrupted runs through, on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
      requireDatabase(driver, context)
      const { db, migrate } = await historical(driver)
      await db.execute(sql`insert into runs (project_id, agent_id, role, state, ended_at)
        select p.id, a.id, 'pm', s.state::run_state, now() from projects p, agents a, (values ('completed'), ('interrupted')) s(state) where a.role = 'pm'`)
      await db.execute(insertDeveloperRun('interrupted', null, true))
      await db.execute(insertDeveloperRun('running', null, false))

      await migrate(beforeOneTable)

      expect((await db.execute(sql`select count(*)::int as n from runs`)).rows).toEqual([{ n: 4 }])
      await expect(db.execute(insertDeveloperRun('running', null, true))).rejects.toThrow()
    })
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
  ])('0071 gives Reins the conversations, their messages and Juno, and ends live PM runs on $driver (D36)', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0071_reins_server')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db, migrate } = await open(driver)
    await migrate(before)
    const actor = sql`'{"kind":"human","userId":"00000000-0000-4000-8000-000000000001"}'::jsonb`
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('P', 'p', 'PA', 'o/r', 'main')`)
    await db.execute(sql`insert into agents (name, role, runtime, paused) values ('Juno', 'pm', 'codex', true), ('Atlas', 'developer', 'claude-code', false)`)
    await db.execute(sql`insert into plan_sessions (project_id, title, agent_session_id, created_by) select id, 'Login', 'agent-1', ${actor} from projects`)
    await db.execute(sql`insert into runs (project_id, agent_id, role, state, plan_session_id, pm_job, lease_epoch)
      select s.project_id, a.id, 'pm', st::run_state, s.id, case when st = 'queued' then '{"prompt":"Hi"}'::jsonb end, 1
      from plan_sessions s, agents a, unnest(array['queued', 'running']) st where a.role = 'pm'`)
    await db.execute(sql`insert into runs (project_id, agent_id, role, state, plan_session_id, ended_at, lease_epoch)
      select s.project_id, a.id, 'pm', 'completed', s.id, now(), 1 from plan_sessions s, agents a where a.role = 'pm'`)
    await db.execute(sql`insert into plan_messages (session_id, role, kind, text, run_id)
      select s.id, 'pm', 'message', 'Done', r.id from plan_sessions s, runs r where r.state = 'completed'`)
    const messages = (await db.execute(sql`select * from plan_messages`)).rows

    await migrate(beforeOneTable)

    expect((await db.execute(sql`select title, agent_session_id from conversations`)).rows).toEqual([{ title: 'Login', agent_session_id: 'agent-1' }])
    expect((await db.execute(sql`select * from messages`)).rows).toEqual(messages)
    expect((await db.execute(sql`select name, runtime, paused from reins.agent`)).rows).toEqual([{ name: 'Juno', runtime: 'codex', paused: true }])
    // Factory no longer runs PM turns: a waiting or live one ended, history stays
    expect((await db.execute(sql`select state::text from runs order by number`)).rows).toEqual([{ state: 'interrupted' }, { state: 'interrupted' }, { state: 'completed' }])
    // A message's turn may be a Reins turn, so a deleted run leaves it be
    await db.execute(sql`delete from runs where state = 'completed'`)
    expect((await db.execute(sql`select run_id from messages`)).rows).toEqual([{ run_id: messages[0]!.run_id }])
    // A project's conversation still holds only that project's plans
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Q', 'q', 'QA', 'o/q', 'main')`)
    await expect(db.execute(sql`insert into plans (session_id, project_id, version, title) select c.id, p.id, 1, 'Plan' from conversations c, projects p where p.slug = 'q'`)).rejects.toThrow()
  })

  // A database at `before` holding what `seed` wrote, then opened the way the
  // server opens it at startup. Capture database notices separately from slow-query warnings.
  it.for([
    { driver: 'pglite' as const },
    { driver: 'postgres' as const }
  ])('0075 folds each delivery into its parent task and rewrites every id that named it, on $driver', { timeout: 60_000 }, async ({ driver }, context) => {
    requireDatabase(driver, context)
    const { db, migrate } = await open(driver)
    await migrate(beforeOneTable)
    const human = '{"kind":"human","userId":"u"}'
    const one = (query: ReturnType<typeof sql>) => db.execute(query).then(r => r.rows[0] as Record<string, unknown>)
    await db.execute(sql`insert into projects (name, slug, prefix, repository, default_branch, next_task_number, epic_review_mode_default) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main', 9, 'direct')`)
    await db.execute(sql.raw(`insert into tasks (project_id, number, title, type, status, created_by) select id, 1, 'Saved searches', 'task', 'parent', '${human}' from projects`))
    // A parent with two subtasks, and one task delivering alone
    await db.execute(sql.raw(`insert into epics (project_id, task_id, title, description, review_mode, branch, pr_number, pr_head_sha, review_state, created_by)
      select p.id, t.id, 'Saved searches', 'Search API and UI', 'epic', 'corral/epic-a', 42, 'head-a', 'in_review', '${human}' from projects p join tasks t on t.number = 1`))
    await db.execute(sql.raw(`insert into epics (project_id, title, description, review_mode, branch, created_by)
      select id, 'Alone', E'One line\n\n- two', 'epic', 'corral/epic-b', '${human}' from projects`))
    const epic = async (title: string) => (await one(sql`select id from epics where title = ${title}`)).id as string
    const [grouped, alone] = [await epic('Saved searches'), await epic('Alone')]
    await db.execute(sql.raw(`insert into tasks (project_id, number, title, type, status, created_by, epic_id, integration_protocol)
      select p.id, v.n, v.t, 'task', 'ready', '${human}', v.e::uuid, 1 from projects p, (values (2, 'API', '${grouped}'), (3, 'UI', '${grouped}'), (4, 'Only', '${alone}')) as v(n, t, e)`))
    await db.execute(sql`insert into epic_dependencies (project_id, epic_id, depends_on_epic_id) select id, ${alone}, ${grouped} from projects`)
    await db.execute(sql`insert into agents (name, role) values ('Vera', 'reviewer')`)
    await db.execute(sql`insert into runs (project_id, agent_id, epic_id, role, state, ended_at, outcome) select p.id, a.id, ${grouped}, 'reviewer', 'completed', now(), 'approved' from projects p, agents a`)
    await db.execute(sql`insert into epic_review_rounds (epic_id, run_id, reviewer_id, round, head_sha, verdict, summary) select ${grouped}, r.id, r.agent_id, 1, 'head-a', 'approved', 'Fits' from runs r`)
    await db.execute(sql`insert into task_integration_operations (epic_id, kind, state, expected_target_sha, onto_sha, lease_epoch, result_head_sha) values (${alone}, 'rebase', 'succeeded', 'a', 'b', 1, 'c')`)
    await db.execute(sql.raw(`insert into audit_log (project_id, actor, action, detail) select id, '${human}', 'epic.pr', jsonb_build_object('epicId', '${grouped}', 'event', 'merged') from projects`))
    await db.execute(sql`insert into inbox_reads (key) values (${`epic_review:${alone}`})`)

    await migrate(migrationsFolder)

    const parent = await one(sql`select id, number, delivery_review_mode::text as mode, delivery_branch, delivery_pr_number, delivery_pr_head_sha, delivery_review_state::text as state from tasks where number = 1`)
    expect(parent).toMatchObject({ number: 1, mode: 'parent', delivery_branch: 'corral/epic-a', delivery_pr_number: 42, delivery_pr_head_sha: 'head-a', state: 'in_review' })
    const unlisted = await one(sql`select id, number, title, status::text as status, description, delivery_branch from tasks where title = 'Alone'`)
    expect(unlisted).toMatchObject({ number: null, status: 'parent', delivery_branch: 'corral/epic-b' })
    expect(unlisted.description).toEqual({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One line\n\n- two' }] }] })
    expect((await db.execute(sql`select number, parent_id from tasks where number in (2, 3, 4) order by number`)).rows).toEqual([
      { number: 2, parent_id: parent.id }, { number: 3, parent_id: parent.id }, { number: 4, parent_id: unlisted.id }
    ])
    expect(await one(sql`select parent_id, depends_on_parent_id from delivery_dependencies`)).toEqual({ parent_id: unlisted.id, depends_on_parent_id: parent.id })
    expect(await one(sql`select parent_id from runs`)).toEqual({ parent_id: parent.id })
    expect(await one(sql`select parent_id, summary from delivery_review_rounds`)).toEqual({ parent_id: parent.id, summary: 'Fits' })
    expect(await one(sql`select parent_id from task_integration_operations`)).toEqual({ parent_id: unlisted.id })
    expect(await one(sql`select action, detail from audit_log`)).toEqual({ action: 'delivery.pr', detail: { parentId: parent.id, event: 'merged' } })
    expect(await one(sql`select key from inbox_reads`)).toEqual({ key: `delivery_review:${String(unlisted.id)}` })
    expect(await one(sql`select default_review_mode::text as mode from projects`)).toEqual({ mode: 'direct' })
    expect((await db.execute(sql`select table_name from information_schema.tables where table_name like '%epic%'`)).rows).toEqual([])
    // A parent always has its delivery
    await expect(db.execute(sql`update tasks set delivery_review_mode = null where number = 1`)).rejects.toThrow()
  })

  async function startServerOn(driver: 'pglite' | 'postgres', before: string, seed: (db: RowsDatabase) => Promise<unknown>) {
    let location: DatabaseLocation
    if (driver === 'pglite') {
      const dataDir = await mkdtemp(join(tmpdir(), 'corral-pgdata-'))
      cleanup.push(() => rm(dataDir, { recursive: true, force: true }))
      const client = new PGlite(dataDir)
      await client.exec(SET_PATH)
      const db = drizzle(client, { casing: 'snake_case' })
      await migrate(db, { migrationsFolder: before })
      await seed(db)
      await client.close()
      location = { driver, dataDir }
    } else {
      const { db, migrate, url } = await open(driver)
      await migrate(before)
      await seed(db as unknown as RowsDatabase)
      location = { driver, url: url! }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanup.push(async () => warn.mockRestore())
    const { db, close } = await openDatabase(location)
    cleanup.unshift(close)
    return { db: db as unknown as RowsDatabase, warnings: warn.mock.calls.map(call => String(call[0])).filter(message => message.startsWith('Database warning:')) }
  }

  // An empty database to migrate step by step: PGlite in memory, or a
  // throwaway database on the test Postgres server
  async function open(driver: 'pglite' | 'postgres') {
    if (driver === 'pglite') {
      const client = new PGlite()
      await client.exec(SET_PATH)
      cleanup.push(() => client.close())
      const db = drizzle(client, { casing: 'snake_case' })
      return { db, migrate: (folder: string) => migrate(db, { migrationsFolder: folder }) }
    }
    const adminUrl = process.env.CORRAL_DATABASE_URL!
    const name = `corral_migration_${randomUUID().replaceAll('-', '')}`
    const admin = new pg.Client({ connectionString: adminUrl })
    await admin.connect()
    await admin.query(`create database ${name}`)
    cleanup.push(async () => {
      await admin.query(`drop database if exists ${name}`)
      await admin.end()
    })
    const url = new URL(adminUrl)
    url.pathname = `/${name}`
    const pool = new pg.Pool({ connectionString: url.href, options: `-c search_path=${SEARCH_PATH.replaceAll(' ', '')}` })
    cleanup.unshift(() => pool.end())
    const db = drizzlePg(pool, { casing: 'snake_case' })
    return { db, url: url.href, migrate: (folder: string) => migratePg(db, { migrationsFolder: folder }) }
  }
})
