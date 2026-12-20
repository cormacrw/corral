import { sql } from 'drizzle-orm'
import { rm } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { beforeOneTable, migrationFixture, migrationsBefore, withoutPmJob } from './migrations-fixture.ts'
import { requireDatabase } from './testing.ts'

describe('migrations', () => {
  const { cleanup, open, startServerOn } = migrationFixture()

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
})
