import { sql } from 'drizzle-orm'
import { rm } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { beforeOneTable, migrationFixture, migrationsBefore, migrationsFolder, PARENT_MIGRATION, STATE_TYPES_MIGRATION, TASK_KIND_MIGRATION } from './migrations-fixture.ts'
import { requireDatabase } from './testing.ts'

describe('migrations', () => {
  const { cleanup, open, startServerOn } = migrationFixture()

  it.for(['pglite', 'postgres'] as const)('queues only unleased author work on %s', { timeout: 60_000 }, async (driver, context) => {
    requireDatabase(driver, context)
    const before = await migrationsBefore('0079_overconfident_jack_murdock')
    cleanup.push(() => rm(before, { recursive: true, force: true }))
    const { db } = await startServerOn(driver, before, async (seeded) => {
      await seeded.execute(sql`insert into projects (name, slug, prefix, repository, default_branch) values ('Test app', 'test-app', 'TA', 'cormacrw/test-app', 'main')`)
      await seeded.execute(sql`insert into tasks (project_id, number, title, type, status, created_by, lease_epoch, review_rounds, branch)
        select id, n, 'Work', 'task', 'in_progress', '{"kind":"human","userId":"u"}', 3, 1, 'fix' from projects cross join generate_series(1,2) n`)
      await seeded.execute(sql`insert into agents (name, role) values ('Author', 'developer')`)
      await seeded.execute(sql`insert into runs (agent_id, project_id, task_id, role, lease_epoch)
        select a.id, t.project_id, t.id, 'developer', 3 from agents a, tasks t where t.number = 2`)
      await seeded.execute(sql`update tasks set lease_run_id = runs.id, lease_role = 'developer', lease_expires_at = now() + interval '1 hour' from runs where tasks.id = runs.task_id`)
    })
    expect((await db.execute(sql`select number, status, branch, review_rounds, lease_epoch, lease_run_id from tasks order by number`)).rows).toEqual([
      { number: 1, status: 'ready', branch: 'fix', review_rounds: 1, lease_epoch: 3, lease_run_id: null },
      { number: 2, status: 'in_progress', branch: 'fix', review_rounds: 1, lease_epoch: 3, lease_run_id: expect.any(String) }
    ])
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
        (1, 'Active', 'agent_review', 'Two', null, 11, 'https://pr/11', 0),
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
})
