# One database, a schema per app (D35)

- **Tables come from `packages/backend/db/src/schema/schemas.ts`** (`factory.table`, `plan.table` for the `reins` schema, `stable.table`, `corral.table`), never `pgTable`, so nothing new lands in `public`. Enums too (`factory.enum`).
- **Search path.** Every connection sets `factory, reins, stable, corral, public`, so raw SQL and the 0060 triggers (whose functions also pin it) find tables unqualified. A raw `pg`/PGlite connection in a test has to set it too (see `SET_PATH` in `migrations-fixture.ts`).
- **`FOR UPDATE OF` must name the table bare.** Drizzle writes `of "factory"."tasks"`, which Postgres rejects; `timedDriver` (`query-timing.ts`) strips the schema from a locking clause for every query. Keep queries going through it.
- **Migration 0069 was written by hand** (moving tables needs `SET SCHEMA`, which drizzle-kit can't infer without asking). Its snapshot came from generating the whole schema into an empty folder; `drizzle-kit generate` afterwards reports no changes, which is the check that the snapshot is right.
- **Migrations run under an advisory lock**, since several apps open the database at once in `pnpm dev` and when deployed.
- **`pnpm dev`'s database** is an embedded Postgres in `.corral/postgres` (`@corral/db/dev-postgres`); the demo and tests stay on PGlite.
- **Postgres suites are flaky under load on a laptop:** the `testing.test.ts`, `client.test.ts` and real-git integration files time out in full parallel runs on the commit before D35 too. Run a file on its own before suspecting a change.
